import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import type { InkApiTarget } from "./inkApi";
import { useInkRevisionSync, type InkRevisionSync } from "./useInkProcurement";

const ENV = "env-local" as EnvironmentId;

function Probe({
  sync,
  revision,
  target,
}: {
  readonly sync: InkRevisionSync;
  readonly revision: number;
  readonly target: InkApiTarget;
}) {
  useInkRevisionSync(sync, revision, target);
  return null;
}

it("re-applies the revision after a project switch, even when both share its number", async () => {
  const calls: string[] = [];
  const state = { project: null as string | null, revision: null as number | null };
  const sync: InkRevisionSync = {
    read: () => ({
      revision: state.revision,
      // Like the real stores: the same target again is a no-op.
      setTarget: (target) => {
        if ((target?.projectId ?? null) === state.project) return;
        calls.push(`target ${target?.projectId}`);
        state.project = target?.projectId ?? null;
        state.revision = null;
      },
      setRevision: (revision) => {
        calls.push(`revision ${revision}`);
        state.revision = revision;
      },
    }),
    refresh: () => undefined,
  };

  await using screen = await render(
    <Probe sync={sync} revision={3} target={{ environmentId: ENV, projectId: "alpha" }} />,
  );
  await vi.waitFor(() => expect(calls).toEqual(["target alpha", "revision 3"]));

  await screen.rerender(
    <Probe sync={sync} revision={3} target={{ environmentId: ENV, projectId: "beta" }} />,
  );
  await vi.waitFor(() =>
    expect(calls).toEqual(["target alpha", "revision 3", "target beta", "revision 3"]),
  );
  expect(state.revision).toBe(3);
});
