/**
 * Keys for credential-gated `ink buy` vendors, kept in the server secret store. Only presence and
 * a short hint leave this module; only `ink buy` runs get the values. A saved key overrides the
 * same variable from the server's environment for every later run; removing it falls back.
 */
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import type * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { isRecord } from "./inkUtil.ts";

/** The variables each credential-gated `ink buy` adapter reads (`VendorAuth::env_vars`). */
const VENDOR_CREDENTIALS = [
  /** `ink buy` reads `FABWORKS_API_KEY` before `FABWORKS_OAUTH_TOKEN`, so a saved key wins. */
  { vendor: "fabworks", fields: ["FABWORKS_API_KEY"], shellAlternates: ["FABWORKS_OAUTH_TOKEN"] },
  { vendor: "digikey", fields: ["DIGIKEY_CLIENT_ID", "DIGIKEY_CLIENT_SECRET"] },
  { vendor: "mouser", fields: ["MOUSER_API_KEY"] },
  { vendor: "craftcloud", fields: ["CRAFTCLOUD_API_KEY"] },
] as const satisfies ReadonlyArray<{
  readonly vendor: string;
  readonly fields: readonly string[];
  readonly shellAlternates?: readonly string[];
}>;

export type VendorCredentialId = (typeof VENDOR_CREDENTIALS)[number]["vendor"];
type VendorCredential = (typeof VENDOR_CREDENTIALS)[number];

export interface VendorCredentialStatus {
  readonly vendor: VendorCredentialId;
  /** Saved in Ink Build. */
  readonly configured: boolean;
  /** Last four characters of the saved secret, only when it is long enough not to give it away. */
  readonly last4: string | null;
  /** The server's own environment already sets it; a saved key takes precedence. */
  readonly fromEnvironment: boolean;
}

export interface VendorSecrets {
  readonly status: () => VendorCredentialStatus[];
  /** Saved values as `ink buy` variables, to lay over the server's environment. */
  readonly env: () => Readonly<Record<string, string>>;
  /** Bumped by every save and removal; keys plan caches so no plan outlives a key change. */
  readonly version: () => number;
  readonly save: (
    vendor: VendorCredentialId,
    values: Readonly<Record<string, string>>,
  ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
  readonly remove: (
    vendor: VendorCredentialId,
  ) => Effect.Effect<void, ServerSecretStore.SecretStoreError>;
}

const MAX_VALUE_LENGTH = 4096;
const MIN_LENGTH_FOR_HINT = 12;

const secretName = (vendor: VendorCredentialId) => `ink-vendor-${vendor}`;

export function findVendorCredential(vendor: string): VendorCredential | null {
  return VENDOR_CREDENTIALS.find((entry) => entry.vendor === vendor) ?? null;
}

/**
 * Reads `{ values: { VAR: "..." } }` for one vendor: every field present, trimmed, printable and
 * without whitespace, since a key is pasted into a single environment variable.
 */
export function parseVendorCredentialInput(
  vendor: VendorCredentialId,
  body: unknown,
): { readonly values: Record<string, string> } | { readonly error: string } {
  const entry = findVendorCredential(vendor)!;
  const raw = isRecord(body) && isRecord(body.values) ? body.values : null;
  if (!raw) return { error: "Send the key as values." };
  const values: Record<string, string> = {};
  for (const field of entry.fields) {
    const value = typeof raw[field] === "string" ? raw[field].trim() : "";
    if (!value) return { error: `${field} is required.` };
    if (value.length > MAX_VALUE_LENGTH) return { error: `${field} is too long.` };
    if (/[\s\u0000-\u001f\u007f]/.test(value))
      return { error: `${field} has spaces or line breaks.` };
    values[field] = value;
  }
  return { values };
}

function decodeStored(entry: VendorCredential, bytes: Uint8Array): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(parsed)) return null;
    const values: Record<string, string> = {};
    for (const field of entry.fields) {
      const value = parsed[field];
      if (typeof value !== "string" || !value) return null;
      values[field] = value;
    }
    return values;
  } catch {
    return null;
  }
}

/** The secret a hint is taken from: the last field, which is the secret half of a pair. */
function hintOf(entry: VendorCredential, values: Readonly<Record<string, string>>): string | null {
  const secret = values[entry.fields[entry.fields.length - 1]!] ?? "";
  return secret.length >= MIN_LENGTH_FOR_HINT ? secret.slice(-4) : null;
}

function setInShell(entry: VendorCredential, shell: NodeJS.ProcessEnv): boolean {
  const has = (name: string) => Boolean(shell[name]?.trim());
  if (entry.fields.every(has)) return true;
  return "shellAlternates" in entry && entry.shellAlternates.some(has);
}

/** Loads saved keys once; reads afterwards are synchronous so every `ink buy` spawn sees them. */
export const makeVendorSecrets = Effect.fn("ink.vendorSecrets.make")(function* (
  store: ServerSecretStore.ServerSecretStore["Service"],
  shell: NodeJS.ProcessEnv = process.env,
) {
  const saved = new Map<VendorCredentialId, Record<string, string>>();
  let version = 0;
  // One write at a time, so what `ink buy` gets always matches what a restart loads.
  const writes = yield* Semaphore.make(1);
  for (const entry of VENDOR_CREDENTIALS) {
    const stored = yield* store.get(secretName(entry.vendor)).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Could not read a saved vendor key", {
          vendor: entry.vendor,
          error: error._tag,
        }).pipe(Effect.as(Option.none<Uint8Array>())),
      ),
    );
    if (Option.isNone(stored)) continue;
    const values = decodeStored(entry, stored.value);
    if (values) saved.set(entry.vendor, values);
    else yield* Effect.logWarning("Ignored an unreadable vendor key", { vendor: entry.vendor });
  }

  const secrets: VendorSecrets = {
    status: () =>
      VENDOR_CREDENTIALS.map((entry) => {
        const values = saved.get(entry.vendor);
        return {
          vendor: entry.vendor,
          configured: values !== undefined,
          last4: values ? hintOf(entry, values) : null,
          fromEnvironment: setInShell(entry, shell),
        };
      }),
    env: () => Object.assign({}, ...saved.values()),
    version: () => version,
    save: (vendor, values) =>
      writes.withPermits(1)(
        store.set(secretName(vendor), new TextEncoder().encode(JSON.stringify(values))).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              saved.set(vendor, { ...values });
              version += 1;
            }),
          ),
        ),
      ),
    remove: (vendor) =>
      writes.withPermits(1)(
        store.remove(secretName(vendor)).pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              saved.delete(vendor);
              version += 1;
            }),
          ),
        ),
      ),
  };
  return secrets;
});
