import { useGT } from "gt-react";
import { ArrowLeftIcon, CheckIcon, PlusIcon, RadioIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { InputGroup, InputGroupAddon } from "../../components/ui/input-group";
import { Spinner } from "../../components/ui/spinner";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import { InkPrinterArt } from "./InkPrinterArt";
import { InkPrinterCard } from "./InkPrinterCard";
import { InkPrinterDetail } from "./InkPrinterDetail";
import { GROUP, SELECT } from "./printerStyles";
import {
  isKlipper,
  isPrusa,
  printerModels,
  type Host,
  type Printer,
  request,
  type RequestError,
  useInkPrinters,
} from "./useInkPrinters";

interface Device {
  /** Absent from a server that only finds Bambu printers. */
  kind?: "bambu" | "prusa" | "moonraker";
  host: string;
  /** Only Klipper printers announce one. */
  port?: number;
  /** Only Bambu printers announce one. */
  serial?: string;
  /** Empty where a printer does not say. */
  model: string;
  name?: string;
}
const known = (model: string) => printerModels.find((m) => m === model);
// One host can run several Moonrakers, each on its own port.
const deviceKey = (device: Device) =>
  device.serial ?? `${device.kind}:${device.host}:${device.port ?? ""}`;

function Connect({
  busy,
  devices,
  discover,
  submit,
  close,
}: {
  busy: boolean;
  devices: Device[] | undefined;
  discover: () => void;
  submit: (config: unknown) => void;
  close: () => void;
}) {
  const gt = useGT();
  const accessHint = useId();
  const [device, choose] = useState<Device>();
  const [model, setModel] = useState("");
  const password = useRef<HTMLInputElement>(null);
  const modelPicker = useRef<HTMLSelectElement>(null);
  // A found PrusaLink or Klipper printer keeps its own fields while its model is still to be picked.
  const prusa = isPrusa(model) || (!model && device?.kind === "prusa");
  const klipper = isKlipper(model) || (!model && device?.kind === "moonraker");
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit(Object.fromEntries(new FormData(e.currentTarget)));
      }}
    >
      <header className="flex items-center gap-2">
        <Button variant="ghost" size="icon-sm" aria-label={gt`Back to printers`} onClick={close}>
          <ArrowLeftIcon />
        </Button>
        <h2 className="min-w-0 flex-1 wrap-anywhere text-sm font-medium">{gt`Connect printer`}</h2>
        <Button
          type="button"
          size="compact"
          variant="ghost-muted"
          disabled={busy}
          onClick={discover}
        >
          {busy ? <Spinner size="xs" /> : <RadioIcon />}
          {gt`Discover`}
        </Button>
      </header>
      {devices?.length === 0 && (
        <p className="px-1 text-xs text-muted-foreground">{gt`No printers found on this network.`}</p>
      )}
      {devices?.length ? (
        <ul className={GROUP}>
          {devices.map((d) => {
            const found = known(d.model);
            const chosen = device !== undefined && deviceKey(device) === deviceKey(d);
            return (
              <li key={deviceKey(d)}>
                <button
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => {
                    flushSync(() => {
                      choose(d);
                      // The model picks the G-code, so it is never guessed: a printer that
                      // doesn't say, or isn't one Ink Build drives, is left for the person.
                      setModel(found ?? "");
                    });
                    // The address is filled in; go to what is left.
                    if (d.kind === "prusa" || d.kind === "moonraker")
                      (found ? password : modelPicker).current?.focus();
                  }}
                  className={cn(
                    "flex w-full cursor-pointer items-center gap-2.5 px-2 py-1.5 text-start text-xs transition-colors hover:bg-accent/50",
                    chosen && "bg-accent/60",
                    INK_INSET_FOCUS_RING,
                  )}
                >
                  {found ? (
                    <InkPrinterArt model={found} className="size-8 shrink-0" />
                  ) : (
                    <span className="size-8 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">
                      {d.name || d.model || d.host}
                    </span>
                    <span className="block truncate text-muted-foreground tabular-nums">
                      {d.kind === "moonraker"
                        ? `${d.model || "Klipper"} · ${d.host}:${d.port}`
                        : `${d.model || "PrusaLink"} · ${d.host}`}
                    </span>
                  </span>
                  {chosen && <CheckIcon aria-hidden className="size-3.5 text-foreground/70" />}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <fieldset key={device && deviceKey(device)} className="min-w-0 space-y-2" disabled={busy}>
        <Input
          nativeInput
          size="compact"
          required
          name="name"
          defaultValue={device?.name}
          aria-label={gt`Printer name`}
          placeholder={gt`Printer name`}
          maxLength={80}
        />
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-2 tabular-nums">
          <select
            ref={modelPicker}
            name="model"
            aria-label={gt`Model`}
            required
            value={model}
            onChange={(e) => setModel(e.target.value)}
            className={SELECT}
          >
            <option value="" disabled>{gt`Model`}</option>
            {printerModels.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
          <Input
            nativeInput
            size="compact"
            required
            name="host"
            inputMode="decimal"
            defaultValue={device?.host}
            aria-label={gt`LAN IP address`}
            placeholder={gt`LAN IP address`}
          />
          {klipper ? (
            <>
              {/* It comes filled in, so a placeholder would never say what the number is. */}
              <InputGroup>
                <InputGroupAddon>
                  <span aria-hidden className="text-xs text-muted-foreground">
                    {gt`Port`}
                  </span>
                </InputGroupAddon>
                <Input
                  nativeInput
                  size="compact"
                  required
                  name="port"
                  type="number"
                  min={1}
                  max={65535}
                  defaultValue={device?.port ?? 7125}
                  aria-label={gt`Moonraker port`}
                />
              </InputGroup>
              <Input
                key="apiKey"
                ref={password}
                nativeInput
                size="compact"
                name="apiKey"
                autoComplete="off"
                type="password"
                maxLength={128}
                aria-label={gt`API key (optional)`}
                aria-describedby={accessHint}
                placeholder={gt`API key (optional)`}
              />
            </>
          ) : prusa ? (
            <Input
              key="password"
              ref={password}
              nativeInput
              size="compact"
              required
              name="accessCode"
              autoComplete="off"
              type="password"
              maxLength={128}
              aria-label={gt`PrusaLink password`}
              aria-describedby={accessHint}
              placeholder={gt`PrusaLink password`}
            />
          ) : (
            <>
              <Input
                nativeInput
                size="compact"
                required
                name="serial"
                defaultValue={device?.serial}
                aria-label={gt`Serial number`}
                placeholder={gt`Serial number`}
              />
              <Input
                nativeInput
                size="compact"
                required
                name="accessCode"
                autoComplete="off"
                type="password"
                minLength={8}
                maxLength={8}
                aria-label={gt`LAN access code`}
                aria-describedby={accessHint}
                placeholder={gt`LAN access code`}
              />
            </>
          )}
        </div>
        <p id={accessHint} className="px-1 text-xs text-muted-foreground">
          {klipper
            ? model === "Klipper"
              ? gt`Ink Build watches and controls any Klipper printer, and slices only for the two Voron models.`
              : gt`Leave the API key empty unless Moonraker asks for one. Mainsail and Fluidd show it.`
            : prusa
              ? gt`On the printer, open Settings, Network, PrusaLink for its address and password.`
              : gt`The access code is in the printer’s network settings.`}
        </p>
      </fieldset>
      <div className="flex items-center gap-2">
        <label className="me-auto inline-flex min-h-7 cursor-pointer items-center rounded-md px-2 text-xs text-muted-foreground transition-colors hover:text-foreground has-focus-visible:ring-2 has-focus-visible:ring-ring has-focus-visible:ring-inset">
          {gt`Import JSON`}
          <input
            className="sr-only"
            type="file"
            accept=".json"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) submit(f);
            }}
          />
        </label>
        <Button size="compact" type="submit" disabled={busy}>{gt`Connect`}</Button>
      </div>
    </form>
  );
}

/** Three of the machines Ink Build drives, as the empty shop's only decoration. */
function EmptyShop() {
  const shown: Printer["model"][] = ["A1 Mini", "X1C", "Prusa MINI"];
  return (
    <div aria-hidden className="flex items-end -space-x-3">
      {shown.map((model, i) => (
        <InkPrinterArt
          key={model}
          model={model}
          className={i === 1 ? "relative z-10 size-20" : "size-16"}
        />
      ))}
    </div>
  );
}

export default function InkPrintersSurface({ environmentId: host }: { environmentId: Host }) {
  const gt = useGT();
  const { data, failed, reload } = useInkPrinters(host);
  const [selected, select] = useState("");
  const [adding, add] = useState(false);
  const [devices, found] = useState<Device[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const printer = data?.printers.find((p) => p.id === selected);
  async function run(action: string, config?: unknown) {
    setBusy(true);
    setError("");
    const file = config instanceof File;
    try {
      let payload = config;
      if (config instanceof File) {
        try {
          payload = JSON.parse(await config.text()) as unknown;
        } catch {
          setError(gt`That file isn’t a printer JSON export.`);
          setBusy(false);
          return;
        }
      }
      const response = await request(host, action, { config: payload });
      if (action === "discover") {
        const result = (await response.json()) as { devices: Device[] };
        found(result.devices);
      } else {
        add(false);
        found(undefined);
        reload();
      }
    } catch (failure) {
      const { status, reason } = failure as RequestError;
      // Adding only saves the details; nothing has tried the printer yet.
      setError(
        reason ??
          (status === 401
            ? action === "discover"
              ? gt`You don’t have permission to control printers.`
              : gt`You don’t have permission to change printer settings.`
            : action === "discover"
              ? gt`Couldn’t search the network. Try again.`
              : action === "import"
                ? gt`Couldn’t import from PancakeSlicer.`
                : file
                  ? gt`No new printers in that file. Check it’s a printer export.`
                  : gt`Couldn’t add the printer. Check its details, or whether it’s already added.`),
      );
    }
    setBusy(false);
  }
  const empty = data && !data.printers.length;
  return (
    <section className="h-full overflow-auto p-3 text-xs" aria-label={gt`Printers`}>
      {failed && !data ? (
        <div className="grid h-full place-items-center">
          <Button variant="ghost-muted" size="compact" onClick={reload}>
            {gt`Printers unavailable · Retry`}
          </Button>
        </div>
      ) : printer ? (
        <InkPrinterDetail
          stale={failed}
          key={printer.id}
          printer={printer}
          host={host}
          back={() => select("")}
          reload={reload}
        />
      ) : adding ? (
        <Connect
          busy={busy}
          devices={devices}
          discover={() => void run("discover")}
          submit={(config) => void run("add", config)}
          close={() => {
            add(false);
            setError("");
            found(undefined);
          }}
        />
      ) : empty ? (
        <div className="flex min-h-full flex-col items-center justify-center gap-4">
          <EmptyShop />
          <div className="flex flex-col items-center gap-1.5">
            <Button size="sm" onClick={() => add(true)}>
              <PlusIcon />
              {gt`Connect printer`}
            </Button>
            {data.importable && (
              <Button
                variant="ghost-muted"
                size="compact"
                disabled={busy}
                onClick={() => void run("import")}
              >{gt`Import from PancakeSlicer`}</Button>
            )}
          </div>
        </div>
      ) : data ? (
        <div className="flex flex-col gap-2">
          {data.notice && (
            <p role="status" className="px-0.5 wrap-anywhere text-warning-foreground">
              {data.notice}
            </p>
          )}
          <ul className={GROUP} aria-label={gt`Printers`}>
            {data.printers.map((p) => (
              <InkPrinterCard key={p.id} printer={p} open={() => select(p.id)} />
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost-muted" size="compact" onClick={() => add(true)}>
              <PlusIcon />
              {gt`Connect printer`}
            </Button>
            {/* A missed poll keeps the last known list on screen; polling carries on. */}
            {failed && (
              <Button variant="ghost-warning" size="compact" onClick={reload}>
                {gt`Printers unavailable · Retry`}
              </Button>
            )}
          </div>
        </div>
      ) : null}
      {error && (
        <p
          role="alert"
          className="mt-3 text-center wrap-anywhere text-xs text-destructive-foreground"
        >
          {error}
        </p>
      )}
    </section>
  );
}
