import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { ENVIRONMENT_RECONNECT_WARNING_GRACE_MS } from "../components/ChatView.logic";
import { isClientHostEnvironment } from "../state/clientHostEnvironment";
import type { EnvironmentPresentation } from "../state/environments";
import { createGtReactMock } from "./testHelpers";
import { LOCAL_INK_RECONNECT_WARNING_GRACE_MS, inkLocalReconnect } from "./useInkLocalReconnect";

const { useGT } = (await createGtReactMock(async <T,>() => ({}) as T)) as {
  useGT: () => Parameters<typeof inkLocalReconnect>[2];
};
const gt = useGT();
const ENV = "env-ink" as EnvironmentId;

type Machine = "this-browser" | "remote-browser" | "desktop-local" | "remote-bearer";

function environment(machine: Machine, phase: EnvironmentConnectionPhase): EnvironmentPresentation {
  const target =
    machine === "this-browser" || machine === "remote-browser"
      ? {
          _tag: "PrimaryConnectionTarget",
          httpBaseUrl:
            machine === "this-browser" ? "http://127.0.0.1:5743" : "http://workshop.tailnet:5743",
        }
      : {
          _tag: "BearerConnectionTarget",
          connectionId: machine === "desktop-local" ? "local:desktop" : "remote-1",
        };
  return {
    environmentId: ENV,
    entry: { target },
    connection: { phase },
  } as unknown as EnvironmentPresentation;
}

/** The banners a web client (no desktop bridge) shows for `machine`. */
function bannersFor(machine: Machine, phase: EnvironmentConnectionPhase) {
  const env = environment(machine, phase);
  const isClientHost = isClientHostEnvironment(ENV, null, env.entry.target, false);
  return inkLocalReconnect(env, isClientHost, gt);
}

describe("inkLocalReconnect", () => {
  it("gives this machine calm wording while it reconnects", () => {
    const local = bannersFor("this-browser", "reconnecting");
    expect(local.graceMs).toBe(LOCAL_INK_RECONNECT_WARNING_GRACE_MS);
    expect(local.graceMs).toBeGreaterThanOrEqual(5_000);
    expect(local.reconnecting).toMatchObject({
      variant: "default",
      title: "Reconnecting to Ink Build…",
    });
  });

  it.each(["offline", "error"] as const)("gives this machine calm wording when %s", (phase) => {
    for (const machine of ["this-browser", "desktop-local"] as const) {
      expect(bannersFor(machine, phase).offline).toEqual({
        variant: "warning",
        title: "Ink Build isn’t responding",
        description: "Your files and work are safe. Reconnect once it’s running again.",
      });
    }
  });

  it("keeps T3's wording for an unsupported server version", () => {
    expect(bannersFor("this-browser", "unsupported").offline).toBeNull();
  });

  it("leaves a browser on another machine to T3, even though it connects as its primary", () => {
    for (const machine of ["remote-browser", "remote-bearer"] as const) {
      for (const phase of ["reconnecting", "offline", "error"] as const) {
        const remote = bannersFor(machine, phase);
        expect(remote.graceMs).toBe(ENVIRONMENT_RECONNECT_WARNING_GRACE_MS);
        expect(remote.reconnecting).toBeNull();
        expect(remote.offline).toBeNull();
      }
    }
    expect(inkLocalReconnect(null, false, gt)).toMatchObject({ reconnecting: null, offline: null });
  });
});
