// oxlint-disable effecttsgo/node-builtin-import -- Gives each live supplier run its own temporary cache folder.
/**
 * Who may ask suppliers, and the one kind of run that carries their Ink Cloud credential: a live
 * `ink buy`. `buildInkSubprocessEnv` takes it out of every other Ink process.
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  INK_CLOUD_API_KEY_ENV,
  INK_CLOUD_API_URL_ENV,
  redactToken,
  type InkCloudAuth,
  type InkCloudConfig,
} from "./inkCloud.ts";
import { isRecord, parseJsonEnvelope, type BridgeAnswer, type RunCli } from "./inkUtil.ts";

export interface SupplierAccount {
  readonly auth: InkCloudAuth & { readonly token: string };
  readonly apiUrl: string;
  /** Stable across token refreshes, so one account's quotes never join another's order. */
  readonly id: string;
}

export type SupplierAccess =
  | { readonly account: SupplierAccount }
  | { readonly refusal: BridgeAnswer };

/** A live check that stopped before any supplier was contacted, or was turned away by Ink Cloud. */
const refuse = (status: number, code: string, error: string) => ({
  refusal: { status, body: { error, code } },
});

export const SUPPLIERS_OFFLINE = refuse(
  409,
  "offline",
  "Ink is offline. Live prices and quotes are unavailable.",
);
export const SUPPLIERS_SIGNED_OUT = refuse(
  401,
  "signed-out",
  "Sign in to your Ink Account to get live prices and quotes.",
);

/** The user a WorkOS token names. Only separates stored quotes. Ink Cloud checks the token itself. */
function accountId(token: string): string {
  let who = token;
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"),
    );
    if (isRecord(claims) && typeof claims.sub === "string" && claims.sub) who = `sub:${claims.sub}`;
  } catch {
    // An API key is its own identity.
  }
  return NodeCrypto.createHash("sha256").update(who).digest("hex");
}

export function supplierAccess({
  cloud,
  cloudAuth,
}: {
  readonly cloud: InkCloudConfig | null;
  readonly cloudAuth: InkCloudAuth;
}): SupplierAccess {
  if (!cloud)
    return refuse(503, "not-configured", "Live prices and quotes are turned off on this host.");
  const { token, source } = cloudAuth;
  if (!token) return SUPPLIERS_SIGNED_OUT;
  return {
    account: {
      auth: { token, source },
      apiUrl: cloud.baseUrl,
      id: `${cloud.baseUrl}\0${accountId(token)}`,
    },
  };
}

/** Where the kernel keeps built geometry (`ink::cache::root`), so moving the supplier cache keeps it warm. */
function kernelCacheDir(env: NodeJS.ProcessEnv): string | null {
  if (env.INK_CACHE_DIR) return env.INK_CACHE_DIR;
  if (NodePath.sep === "\\" && env.LOCALAPPDATA)
    return NodePath.join(env.LOCALAPPDATA, "ink", "cache");
  if (env.XDG_CACHE_HOME) return NodePath.join(env.XDG_CACHE_HOME, "ink");
  const home = env.HOME || env.USERPROFILE;
  return home ? NodePath.join(home, ".cache", "ink") : null;
}

/**
 * Runs `work` with a CLI runner that can reach suppliers as `account`. Supplier answers are cached
 * in a folder that lasts one run, so no account ever reads another's, and the credential is taken
 * out of anything the CLI prints.
 */
export async function withSupplierAccess(
  runCli: RunCli,
  account: SupplierAccount,
  work: (run: RunCli) => Promise<BridgeAnswer>,
): Promise<BridgeAnswer> {
  let rejected = false;
  const answer = await work(async (cli, args, options) => {
    const kernelCache = kernelCacheDir(options.env ?? process.env);
    const cache = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "ink-supplier-"));
    try {
      const run = await runCli(cli, args, {
        ...options,
        supplierEnv: {
          ...(kernelCache ? { INK_CACHE_DIR: kernelCache } : {}),
          XDG_CACHE_HOME: cache,
          [INK_CLOUD_API_KEY_ENV]: account.auth.token,
          [INK_CLOUD_API_URL_ENV]: account.apiUrl,
        },
      });
      const stdout = redactToken(account.auth, run.stdout);
      if (run.code !== 0 && parseJsonEnvelope(stdout)?.code === "unauthorized") rejected = true;
      return { ...run, stdout, stderr: redactToken(account.auth, run.stderr) };
    } finally {
      await NodeFSP.rm(cache, { recursive: true, force: true });
    }
  });
  if (!rejected || answer.status === 200) return answer;
  // Not a 401: a remote client repeats those, and this run already reached Ink Cloud.
  return refuse(
    403,
    "unauthorized",
    account.auth.source === "api-key"
      ? `Ink Cloud rejected this host's $${INK_CLOUD_API_KEY_ENV}.`
      : "Your Ink Account sign-in expired. Sign in again to get live prices and quotes.",
  ).refusal;
}
