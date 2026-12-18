import { useGT } from "gt-react";
import { ExternalLinkIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useOptionalSettingsScope } from "../components/settings/SettingsScopeContext";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Spinner } from "../components/ui/spinner";
import { InkErrorDetail } from "./InkErrorDetail";
import { inkApiTarget, inkFetch } from "./inkApi";
import { formatInkError, isRecord } from "./inkUtil";
import { InkVendorLogo } from "./InkVendorLogo";
import { useInkProcurementStore } from "./useInkProcurement";

const ENDPOINT = "/api/ink/vendor-credentials";

/** Vendors `ink buy` quotes live without any account. */
const KEYLESS_VENDORS = [
  "OSH Cut",
  "Slant 3D",
  "AndyMark",
  "WestCoast Products",
  "McMaster-Carr",
  "goBILDA",
] as const;

type VendorId = "fabworks" | "digikey" | "mouser" | "craftcloud";

interface VendorStatus {
  readonly vendor: VendorId;
  readonly configured: boolean;
  readonly last4: string | null;
  readonly fromEnvironment: boolean;
}

function decodeStatuses(body: unknown): VendorStatus[] | null {
  if (!isRecord(body) || !Array.isArray(body.vendors)) return null;
  return body.vendors.filter(
    (entry): entry is VendorStatus =>
      isRecord(entry) && typeof entry.vendor === "string" && typeof entry.configured === "boolean",
  );
}

/** A failed request: the host's own error text when it sent one, else its status. */
type Failure = { readonly error: string | null; readonly status: number };

/** One vendor-key request; on failure, the host's own error text when it sent one. */
async function request(
  target: ReturnType<typeof inkApiTarget>,
  path: string,
  init: RequestInit,
): Promise<{ readonly statuses: VendorStatus[] } | Failure> {
  try {
    const response = await inkFetch(target, path, { cache: "no-store", ...init });
    const body: unknown = await response.json().catch(() => null);
    const statuses = response.ok ? decodeStatuses(body) : null;
    if (statuses) return { statuses };
    return {
      error: isRecord(body) && typeof body.error === "string" ? body.error : null,
      status: response.status,
    };
  } catch (error) {
    return { error: formatInkError(error), status: 0 };
  }
}

/**
 * Keys for the vendors `ink buy` can quote only with an account. Keys stay on the host; this page
 * only ever sees whether one is saved and its last four characters.
 */
export function InkVendorSettingsSection() {
  const gt = useGT();
  const environmentId = useOptionalSettingsScope()?.target?.environmentId ?? null;
  const target = inkApiTarget(environmentId);

  const keyVendors: ReadonlyArray<{
    readonly vendor: VendorId;
    readonly name: string;
    readonly keyUrl: string;
    readonly fields: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  }> = [
    {
      vendor: "fabworks",
      name: "Fabworks",
      keyUrl: "https://www.fabworks.com/mcp",
      fields: [{ name: "FABWORKS_API_KEY", label: gt`API key` }],
    },
    {
      vendor: "digikey",
      name: "DigiKey",
      keyUrl: "https://developer.digikey.com/",
      fields: [
        { name: "DIGIKEY_CLIENT_ID", label: gt`Client ID` },
        { name: "DIGIKEY_CLIENT_SECRET", label: gt`Client secret` },
      ],
    },
    {
      vendor: "mouser",
      name: "Mouser",
      keyUrl: "https://www.mouser.com/api-search/",
      fields: [{ name: "MOUSER_API_KEY", label: gt`API key` }],
    },
    {
      vendor: "craftcloud",
      name: "Craftcloud",
      keyUrl: "https://api.craftcloud3d.com/v5/docs",
      fields: [{ name: "CRAFTCLOUD_API_KEY", label: gt`API key` }],
    },
  ];

  const [loadAttempt, setLoadAttempt] = useState(0);
  const loadKey = `${environmentId ?? "__local__"}\0${loadAttempt}`;
  /** The last answer, tied to the host and attempt it answers; anything else is still loading. */
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly statuses: VendorStatus[] | null;
    readonly error: Failure | null;
  } | null>(null);
  const [editing, setEditing] = useState<VendorId | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<VendorId | null>(null);
  const [rowError, setRowError] = useState<{ vendor: VendorId; detail: string } | null>(null);
  const current = loaded?.key === loadKey ? loaded : null;
  const failure = (outcome: Failure) =>
    outcome.error ?? gt`Request failed (${{ status: outcome.status }})`;
  const statuses = current?.statuses ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads which vendor keys the target host has saved on mount, environment switch, or Try again.
  useEffect(() => {
    let active = true;
    void request(inkApiTarget(environmentId), ENDPOINT, {}).then((outcome) => {
      if (!active) return;
      setLoaded(
        "error" in outcome
          ? { key: loadKey, statuses: null, error: outcome }
          : { key: loadKey, statuses: outcome.statuses, error: null },
      );
    });
    return () => {
      active = false;
    };
  }, [loadKey, environmentId]);

  async function change(vendor: VendorId, init: RequestInit) {
    setBusy(vendor);
    setRowError(null);
    const outcome = await request(target, `${ENDPOINT}/${vendor}`, init);
    setBusy(null);
    if ("error" in outcome) {
      setRowError({ vendor, detail: failure(outcome) });
      return;
    }
    setLoaded({ key: loadKey, statuses: outcome.statuses, error: null });
    setEditing(null);
    setValues({});
    // Re-price the open order with the new key: its live quotes and refusals predate it.
    void useInkProcurementStore.getState().refreshShop({ keysChanged: true });
  }

  function save(event: FormEvent, vendor: VendorId) {
    event.preventDefault();
    void change(vendor, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    });
  }

  let rows: ReactNode;
  if (current === null) {
    rows = (
      <div aria-busy className="space-y-2 px-3 py-3 sm:px-4">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-8 w-1/2" />
      </div>
    );
  } else if (statuses === null) {
    rows = (
      <SettingsRow
        title={gt`Couldn't load vendor keys`}
        description={
          <InkErrorDetail
            detail={current.error ? failure(current.error) : null}
          >{gt`Check that this host is running.`}</InkErrorDetail>
        }
        control={
          <Button size="sm" variant="outline" onClick={() => setLoadAttempt((n) => n + 1)}>
            {gt`Try again`}
          </Button>
        }
      />
    );
  } else {
    rows = keyVendors.map(({ vendor, name, keyUrl, fields }) => {
      const status = statuses.find((entry) => entry.vendor === vendor);
      const configured = status?.configured === true;
      const open = editing === vendor;
      const working = busy === vendor;
      const description =
        configured && status?.last4 ? gt`Ends in ${{ last4: status.last4 }}` : undefined;
      return (
        <SettingsRow
          key={vendor}
          title={
            <span className="inline-flex items-center gap-2">
              <InkVendorLogo vendor={name} />
              {configured ? (
                <Badge variant="success" size="sm">{gt`Key saved`}</Badge>
              ) : status?.fromEnvironment ? (
                <Badge variant="info" size="sm">{gt`From host environment`}</Badge>
              ) : null}
            </span>
          }
          description={description}
          control={
            open ? null : (
              <div className="flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy !== null}
                  aria-label={configured ? gt`Replace ${{ name }} key` : gt`Add ${{ name }} key`}
                  onClick={() => {
                    setEditing(vendor);
                    setValues({});
                    setRowError(null);
                  }}
                >
                  {configured ? gt`Replace` : gt`Add key`}
                </Button>
                {configured ? (
                  <Button
                    size="icon-sm"
                    variant="ghost-muted"
                    disabled={busy !== null}
                    aria-label={gt`Remove ${{ name }} key`}
                    onClick={() => void change(vendor, { method: "DELETE" })}
                  >
                    {working ? <Spinner size="sm" /> : <Trash2Icon />}
                  </Button>
                ) : null}
              </div>
            )
          }
        >
          {open ? (
            <form
              className="mt-3 flex flex-wrap items-center gap-2 pb-3.5"
              onSubmit={(event) => save(event, vendor)}
            >
              {fields.map((field) => (
                <Input
                  key={field.name}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  required
                  aria-label={gt`${{ name }} ${{ field: field.label }}`}
                  placeholder={field.label}
                  value={values[field.name] ?? ""}
                  onChange={(event) =>
                    setValues((current) => ({ ...current, [field.name]: event.target.value }))
                  }
                  className="w-56"
                />
              ))}
              <Button type="submit" size="sm" disabled={working}>
                {working ? <Spinner size="sm" /> : null}
                {gt`Save`}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={working}
                onClick={() => {
                  setEditing(null);
                  setValues({});
                }}
              >
                {gt`Cancel`}
              </Button>
              <a
                href={keyUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {gt`Get a key`}
                <ExternalLinkIcon className="size-3" />
              </a>
            </form>
          ) : null}
          {rowError?.vendor === vendor ? (
            <p role="alert" className="pb-3 text-xs text-destructive">
              <InkErrorDetail detail={rowError.detail}>
                {gt`Couldn't update the ${{ name }} key.`}
              </InkErrorDetail>
            </p>
          ) : null}
        </SettingsRow>
      );
    });
  }

  return (
    <SettingsSection id="vendor-accounts" title={gt`Vendor accounts`}>
      <SettingsRow title={gt`Ready · No key needed`}>
        <div
          className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 pb-3.5 opacity-80"
          role="list"
          aria-label={gt`Vendors ready without a key`}
        >
          {KEYLESS_VENDORS.map((vendor) => (
            <span key={vendor} role="listitem">
              <InkVendorLogo vendor={vendor} />
            </span>
          ))}
        </div>
      </SettingsRow>
      {rows}
    </SettingsSection>
  );
}
