// oxlint-disable-next-line effecttsgo/node-builtin-import -- Vite resolves the revision before an Effect runtime exists.
import * as NodeChildProcess from "node:child_process";
import type { Rolldown } from "vite-plus/pack";

export const INK_BUILD_VERSION = "0.3.13";

export const inkVersionStamp = (t3Version: string, revision: string) =>
  `Ink Build ${INK_BUILD_VERSION} / T3 ${t3Version} / ${revision}`;

// Capture HEAD before compilation, even when packaging runs later with --skip-build.
export const inkVersionPlugin = (t3Version: string): Rolldown.Plugin => {
  const revision = NodeChildProcess.execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).trim();
  return {
    name: "ink:build-version",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "ink-version.txt",
        source: inkVersionStamp(t3Version, revision),
      });
    },
  };
};
