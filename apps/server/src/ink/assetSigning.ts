import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as AssetSigner from "../assets/AssetSigner.ts";
import { base64UrlDecodeUtf8, base64UrlEncode } from "../auth/utils.ts";

/** Short-lived signed URLs for Ink thumbnails & exports, bucketed for browser image caching. */
const INK_ASSET_TOKEN_TTL_MS = 60 * 60 * 1000;
const INK_ASSET_TOKEN_BUCKET_MS = 30 * 60 * 1000;
const SIGNING_DOMAIN_PREFIX = "ink-asset:";

export type InkAssetScope =
  | "part-thumbnail"
  | "model-thumbnail"
  | "export-artifact"
  | "export-file";

interface InkAssetClaims {
  readonly v: 1;
  readonly scope: InkAssetScope;
  readonly key: string;
  readonly projectId: string | null;
  readonly exp: number;
}

function encodeClaims(claims: InkAssetClaims): string {
  return base64UrlEncode(JSON.stringify(claims));
}

function decodeClaims(encoded: string): InkAssetClaims | null {
  try {
    const parsed = JSON.parse(base64UrlDecodeUtf8(encoded)) as Partial<InkAssetClaims>;
    if (
      parsed.v !== 1 ||
      (parsed.scope !== "part-thumbnail" &&
        parsed.scope !== "model-thumbnail" &&
        parsed.scope !== "export-artifact" &&
        parsed.scope !== "export-file") ||
      typeof parsed.key !== "string" ||
      (parsed.projectId !== null && typeof parsed.projectId !== "string") ||
      typeof parsed.exp !== "number" ||
      !Number.isFinite(parsed.exp)
    ) {
      return null;
    }
    return {
      v: 1,
      scope: parsed.scope,
      key: parsed.key,
      projectId: parsed.projectId,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

export const mintInkAssetSignature = Effect.fn("ink.assetSigning.mint")(function* (
  signer: AssetSigner.AssetSigner["Service"],
  input: {
    readonly scope: InkAssetScope;
    readonly key: string;
    readonly projectId: string | null;
  },
) {
  const now = yield* Clock.currentTimeMillis;
  const exp =
    (Math.floor((now + INK_ASSET_TOKEN_TTL_MS) / INK_ASSET_TOKEN_BUCKET_MS) + 1) *
    INK_ASSET_TOKEN_BUCKET_MS;
  const encoded = encodeClaims({
    v: 1,
    scope: input.scope,
    key: input.key,
    projectId: input.projectId,
    exp,
  });
  const sig = yield* signer.sign(`${SIGNING_DOMAIN_PREFIX}${encoded}`);
  return `${encoded}.${sig}`;
});

export const verifyInkAssetSignature = Effect.fn("ink.assetSigning.verify")(function* (
  signer: AssetSigner.AssetSigner["Service"],
  token: string | null | undefined,
  expected: {
    readonly scope: InkAssetScope;
    readonly key: string;
    readonly projectId: string | null;
  },
) {
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0 || dot >= token.length - 1) return false;
  const encoded = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const validSig = yield* signer
    .verify(`${SIGNING_DOMAIN_PREFIX}${encoded}`, sig)
    .pipe(Effect.orElseSucceed(() => false));
  if (!validSig) return false;
  const claims = decodeClaims(encoded);
  if (!claims) return false;
  const now = yield* Clock.currentTimeMillis;
  if (claims.exp <= now) return false;
  return (
    claims.scope === expected.scope &&
    claims.key === expected.key &&
    claims.projectId === expected.projectId
  );
});

/** Appends a signed `?sig=...` (and rewrites to `/api/ink/p/:projectId/...` when project-scoped). */
export const signInkRelativeAssetUrl = Effect.fn("ink.assetSigning.signUrl")(function* (
  signer: AssetSigner.AssetSigner["Service"],
  input: {
    readonly route: string;
    readonly params: Record<string, string>;
    readonly scope: InkAssetScope;
    readonly key: string;
    readonly projectId: string | null;
  },
) {
  const sig = yield* mintInkAssetSignature(signer, {
    scope: input.scope,
    key: input.key,
    projectId: input.projectId,
  });
  const query = new URLSearchParams(input.params);
  query.set("sig", sig);
  const prefix = input.projectId ? `/api/ink/p/${encodeURIComponent(input.projectId)}` : "/api/ink";
  const suffix = input.route.startsWith("/") ? input.route : `/${input.route}`;
  return `${prefix}${suffix}?${query.toString()}`;
});
