import * as NodeURL from "node:url";

import { build } from "vite-plus";
import { expect, it } from "vite-plus/test";

import { withoutDeviceModelsPlugin } from "../../vite/withoutDeviceModels";
import { deviceKeyboard, deviceModel } from "../components/device/deviceModels";

const entry = NodeURL.fileURLToPath(
  new URL("../components/device/deviceModels.ts", import.meta.url),
);

it("builds the device view without Apple's unlicensed models", async () => {
  const output = await build({
    configFile: false,
    logLevel: "silent",
    plugins: [withoutDeviceModelsPlugin()],
    build: { write: false, rollupOptions: { input: entry, preserveEntrySignatures: "strict" } },
  });
  const files = [output].flat().flatMap((result) => ("output" in result ? result.output : []));
  expect(files.map((file) => file.type)).toEqual(["chunk"]);
  expect(JSON.stringify(files)).not.toMatch(/\.glb"|model\/gltf|data:/);
});

it("falls back to the generic phone and no keyboard accessory", () => {
  for (const name of ["iPhone Duo", "iPhone 18 Pro", "iPhone 18 Pro Max", "iPad Pro 13-inch (M5)"])
    expect(deviceModel("ios", name)).toBeNull();
  expect(deviceKeyboard("ios", "iPad Pro 13-inch (M5)")).toBeNull();
});
