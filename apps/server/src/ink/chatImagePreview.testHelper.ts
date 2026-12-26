import * as NodeZlib from "node:zlib";
import { expect } from "@effect/vitest";
import { readImageDimensions } from "@t3tools/shared/imageDimensions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import { ASSET_ROUTE_PREFIX, issueAssetUrl, resolveAsset } from "../assets/AssetAccess.ts";
import * as ServerConfig from "../config.ts";
import { encodePng } from "./modelThumbnail.ts";

function chunk(name: string, body: Uint8Array) {
  const bytes = Buffer.alloc(body.length + 12);
  bytes.writeUInt32BE(body.length);
  bytes.write(name, 4);
  bytes.set(body, 8);
  bytes.writeUInt32BE(NodeZlib.crc32(bytes.subarray(4, -4)), bytes.length - 4);
  return bytes;
}

// Runs with AssetAccess's real signer, attachment paths and test clock.
export const checkChatImagePreviews = Effect.gen(function* () {
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const attachmentId = "thread-1-00000000-0000-4000-8000-000000000004";
  const file = (yield* Path.Path).join(attachmentsDir, attachmentId + ".png");
  yield* fs.makeDirectory(attachmentsDir, { recursive: true });
  const pixels = new Uint8Array(640 * 480 * 4).fill(255);
  let sample = 1;
  for (let i = 0; i < pixels.length; i += 4) {
    sample = (sample * 16807) % 2147483647;
    pixels[i] = sample & 255;
  }
  const png = () => encodePng({ width: 640, height: 480, pixels }, 4);
  const original = yield* Effect.promise(png);
  yield* fs.writeFile(file, original);
  const issued = yield* issueAssetUrl({ resource: { _tag: "attachment", attachmentId } });
  const token = issued.relativeUrl.slice(ASSET_ROUTE_PREFIX.length + 1).split("/")[0]!;
  const resolve = (variant?: string) => resolveAsset(token, "image.png", variant);
  for (const density of [2, 3]) {
    const result = yield* resolve("tile" + density);
    if (result?.kind !== "bytes") throw new Error("Expected WebP preview");
    expect(readImageDimensions(result.bytes)).toEqual({
      width: 160 * density,
      height: 120 * density,
    });
    expect(result.bytes.length).toBeLessThan(original.length);
  }
  expect(yield* resolve()).toEqual({ kind: "file", path: file });
  expect(yield* resolveAsset(token + "bad", "image.png", "tile2")).toBeNull();
  yield* fs.remove(file);
  expect(yield* resolve("tile2")).toBeNull();
  const header = original.subarray(0, 33);
  const insert = (...chunks: Uint8Array[]) =>
    Buffer.concat([header, ...chunks, original.subarray(33)]);
  // Even a second identical header means the dimensions cannot be trusted.
  yield* fs.writeFile(file, insert(header.subarray(8)));
  expect(yield* resolve("tile2")).toEqual({ kind: "file", path: file });

  const profile = Buffer.alloc(128);
  profile.writeUInt32BE(profile.length);
  profile.write("acsp", 36);
  const icc = chunk(
    "iCCP",
    Buffer.concat([Buffer.from("test\0\0"), NodeZlib.deflateSync(profile)]),
  );
  yield* fs.writeFile(file, insert(icc));
  const tagged = yield* resolve("tile2");
  if (tagged?.kind !== "bytes") throw new Error("Expected profiled preview");
  expect(Buffer.from(tagged.bytes).subarray(38, 38 + profile.length)).toEqual(profile);
  yield* fs.writeFile(
    file,
    insert(chunk("sRGB", Uint8Array.of(0)), chunk("gAMA", Uint8Array.of(0, 0, 177, 143))),
  );
  expect((yield* resolve("tile2"))?.kind).toBe("bytes");

  const tiny = yield* Effect.promise(() => encodePng({ width: 8, height: 8, pixels }));
  pixels[3] = 0;
  for (const fallback of [yield* Effect.promise(png), original.slice(0, -100), tiny]) {
    yield* fs.writeFile(file, fallback);
    expect(yield* resolve("tile2")).toEqual({ kind: "file", path: file });
  }
  yield* fs.writeFile(file, original);
  yield* TestClock.adjust("2 days");
  expect(yield* resolve("tile2")).toBeNull();
});
