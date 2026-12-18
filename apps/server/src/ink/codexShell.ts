import * as Effect from "effect/Effect";

import { isRecord } from "./inkUtil.ts";

function hasCustomPathPolicy(policy: unknown): boolean {
  if (!isRecord(policy)) return false;
  return (
    policy.inherit === "none" ||
    policy.exclude != null ||
    policy.include_only != null ||
    policy.filters != null ||
    (isRecord(policy.set) && ("PATH" in policy.set || "INK_BIN" in policy.set))
  );
}

// The provider strips AppImage paths. Ask Codex once for its resulting PATH, including
// its own helper binaries, then restore only this mount's Ink directory on Ink Build threads.
export const makeInkCodexShellPath = Effect.fnUntraced(function* <E>(
  appDir: string | undefined,
  environment: NodeJS.ProcessEnv,
  probe: Effect.Effect<{ readonly exitCode: number; readonly stdout: string }, E>,
) {
  const bin = `${appDir}/resources/ink/bin`;
  const ink = environment.INK_BIN;
  const readPath = yield* Effect.cached(
    probe.pipe(
      Effect.timeout("500 millis"),
      Effect.map(({ exitCode, stdout }) =>
        exitCode === 0 && /^[^\r\n]+\n$/.test(stdout) ? `${bin}:${stdout.slice(0, -1)}` : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    ),
  );
  return (
    cwd: string | null | undefined,
    bundledInkCli: string | undefined,
    config: Record<string, unknown> | undefined,
  ) =>
    cwd &&
    appDir?.startsWith("/") &&
    !appDir.includes(":") &&
    ink === `${bin}/ink` &&
    ink === bundledInkCli &&
    config !== undefined &&
    !hasCustomPathPolicy(config.shell_environment_policy)
      ? readPath
      : Effect.undefined;
});
