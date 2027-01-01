// oxlint-disable effecttsgo/node-builtin-import -- Uses node:crypto HMAC in unit tests.
import * as NodeCrypto from "node:crypto";

import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { signCustomPartThumbnailsInPayload } from "./http/shared.ts";
import { describe, expect } from "vite-plus/test";

import type * as AssetSigner from "../assets/AssetSigner.ts";
import {
  mintInkAssetSignature,
  signInkRelativeAssetUrl,
  verifyInkAssetSignature,
} from "./assetSigning.ts";

function makeTestSigner(secret = "test-asset-signing-secret"): AssetSigner.AssetSigner["Service"] {
  const hmac = (payload: string) =>
    NodeCrypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return {
    sign: (payload) => Effect.succeed(hmac(payload)),
    verify: (payload, signature) => Effect.succeed(hmac(payload) === signature),
  };
}

describe("ink assetSigning", () => {
  it.effect("signs custom bodies and bought instance paths without mutating cached packets", () =>
    Effect.gen(function* () {
      const signer = makeTestSigner();
      const items = [
        { id: "custom:bracket" },
        { id: "screw", instance_paths: ["root/screw"] },
        { id: "custom:root/left", instance_paths: ["root/right"] },
        { id: "mirror:root/left", instance_paths: ["root/left"] },
        { id: "custom:root/left" },
        { id: "custom:root/long", instance_paths: ["root/" + "x".repeat(160)] },
      ];
      const result = yield* signCustomPartThumbnailsInPayload(
        Option.some(signer),
        items,
        12,
        "alpha",
      );
      expect(items[0]).not.toHaveProperty("thumbnail_url");
      const rows = result as { thumbnail_url: string }[];
      for (const row of rows.slice(4)) expect(row).not.toHaveProperty("thumbnail_url");
      const targets = [];
      for (const row of rows.slice(0, 4)) {
        const url = new URL(row.thumbnail_url, "https://example.org");
        targets.push(url.searchParams.get("target"));
        expect(url.pathname).toBe("/api/ink/p/alpha/part-thumbnail");
        expect(url.searchParams.get("rev")).toBe("12");
        expect(
          yield* verifyInkAssetSignature(signer, url.searchParams.get("sig"), {
            scope: "part-thumbnail",
            key: url.searchParams.get("target")!,
            projectId: "alpha",
          }),
        ).toBe(true);
      }
      expect(targets).toEqual(["bracket", "root/screw", "root/right", "root/left"]);
    }),
  );

  it.effect(
    "mints and verifies scoped asset URLs and rejects tampered, wrong-scope, or wrong-project tokens",
    () =>
      Effect.gen(function* () {
        const signer = makeTestSigner();
        const signedUrl = yield* signInkRelativeAssetUrl(signer, {
          route: "/part-thumbnail",
          params: { target: "intake.plate", rev: "7" },
          scope: "part-thumbnail",
          key: "intake.plate",
          projectId: "proj-alpha",
        });

        expect(signedUrl).toContain("/api/ink/p/proj-alpha/part-thumbnail?");
        const sig = new URLSearchParams(signedUrl.split("?", 2)[1] ?? "").get("sig");
        expect(sig).toBeTruthy();

        expect(
          yield* verifyInkAssetSignature(signer, sig, {
            scope: "part-thumbnail",
            key: "intake.plate",
            projectId: "proj-alpha",
          }),
        ).toBe(true);

        // Wrong projectId -> fail closed.
        expect(
          yield* verifyInkAssetSignature(signer, sig, {
            scope: "part-thumbnail",
            key: "intake.plate",
            projectId: "proj-beta",
          }),
        ).toBe(false);

        // Wrong key -> fail closed.
        expect(
          yield* verifyInkAssetSignature(signer, sig, {
            scope: "part-thumbnail",
            key: "other.part",
            projectId: "proj-alpha",
          }),
        ).toBe(false);

        // Wrong scope -> fail closed.
        expect(
          yield* verifyInkAssetSignature(signer, sig, {
            scope: "export-file",
            key: "intake.plate",
            projectId: "proj-alpha",
          }),
        ).toBe(false);

        // Tampered signature -> fail closed.
        const tampered = `${sig!.slice(0, -1)}${sig!.endsWith("a") ? "b" : "a"}`;
        expect(
          yield* verifyInkAssetSignature(signer, tampered, {
            scope: "part-thumbnail",
            key: "intake.plate",
            projectId: "proj-alpha",
          }),
        ).toBe(false);

        // Different key signer -> fail closed.
        const otherSigner = makeTestSigner("other-secret");
        const sig2 = yield* mintInkAssetSignature(otherSigner, {
          scope: "export-file",
          key: "f1",
          projectId: null,
        });
        expect(
          yield* verifyInkAssetSignature(signer, sig2, {
            scope: "export-file",
            key: "f1",
            projectId: null,
          }),
        ).toBe(false);
      }),
  );
});
