/**
 * `/api/ink/vendor-credentials`: which credential-gated vendors have a key, and saving or removing
 * one. Answers carry presence and a four-character hint only, never a key.
 */
import { AuthSettingsWriteScope } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import {
  findVendorCredential,
  parseVendorCredentialInput,
  type VendorSecrets,
} from "../vendorSecrets.ts";
import { NO_STORE, unauthorized, type InkHttpDeps, type Request } from "./shared.ts";

const ENDPOINT = "/api/ink/vendor-credentials";

const fail = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/** True once the store write lands; a failure is logged by kind only, never with the key. */
const settled = <E extends { readonly _tag: string }>(
  write: Effect.Effect<void, E>,
  vendor: string,
) =>
  write.pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning("Vendor key write failed", { vendor, error: error._tag }).pipe(
        Effect.as(false),
      ),
    ),
  );

export const handleVendorCredentials = Effect.fn("ink.http.vendorCredentials")(function* (
  auth: InkHttpDeps["auth"],
  secrets: VendorSecrets | null,
  request: Request,
) {
  const session = yield* auth
    .getSessionState(request)
    .pipe(Effect.orElseSucceed(() => ({ authenticated: false as const })));
  if (!session.authenticated) return unauthorized();
  if (!secrets) return fail(503, "This host can't store vendor keys.");
  const answer = () =>
    HttpServerResponse.jsonUnsafe({ vendors: secrets.status() }, { headers: NO_STORE });
  if (request.method === "GET") return answer();

  const permissions: readonly string[] =
    "permissions" in session && Array.isArray(session.permissions) ? session.permissions : [];
  if (!permissions.includes(AuthSettingsWriteScope))
    return fail(403, "This device can't change vendor keys.");
  const path = new URL(request.url, "http://host").pathname;
  const entry = path.startsWith(`${ENDPOINT}/`)
    ? findVendorCredential(path.slice(ENDPOINT.length + 1))
    : null;
  if (!entry) return fail(404, "Ink Build has no key setting for that vendor.");

  if (request.method === "DELETE") {
    const removed = yield* settled(secrets.remove(entry.vendor), entry.vendor);
    return removed ? answer() : fail(500, "Couldn't remove the key.");
  }
  const body = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  const input = parseVendorCredentialInput(entry.vendor, body);
  if ("error" in input) return fail(400, input.error);
  const saved = yield* settled(secrets.save(entry.vendor, input.values), entry.vendor);
  return saved ? answer() : fail(500, "Couldn't save the key.");
});

export function makeVendorCredentialRoutes(deps: InkHttpDeps, secrets: VendorSecrets | null) {
  const handle = (request: Request) => handleVendorCredentials(deps.auth, secrets, request);
  return HttpRouter.addAll([
    HttpRouter.route("GET", ENDPOINT, handle),
    HttpRouter.route("PUT", `${ENDPOINT}/*`, handle),
    HttpRouter.route("DELETE", `${ENDPOINT}/*`, handle),
  ]);
}
