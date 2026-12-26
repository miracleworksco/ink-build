import type { Rolldown } from "vite-plus/pack";

export const INK_BUILD_VERSION = "0.3.11";

// Desktop-only patch. Resume matching the product version on the next unified release.
const runtimeFor = (version: string) => (version === "0.3.6" ? "0.3.4" : version);
export const INK_RUNTIME_VERSION = runtimeFor(INK_BUILD_VERSION);

export const inkVersionStamp = (t3Version: string) =>
  `Ink Build ${INK_BUILD_VERSION} / T3 ${t3Version}`;

// The private workflow builds each bundle before running the packager with --skip-build.
export const inkVersionPlugin = (t3Version: string): Rolldown.Plugin => ({
  name: "ink:build-version",
  generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "ink-version.txt",
      source: inkVersionStamp(t3Version),
    });
  },
});
