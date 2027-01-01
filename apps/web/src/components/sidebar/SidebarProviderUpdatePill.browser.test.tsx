import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { SidebarProviderUpdatePill } from "./SidebarProviderUpdatePill";

import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";

const state = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    environment: Atom.make("local").pipe(Atom.keepAlive),
    providers: Atom.make<ServerProvider[]>([]).pipe(Atom.keepAlive),
  };
});
vi.mock("../../state/primaryEnvironment", () => ({ primaryEnvironmentIdAtom: state.environment }));
vi.mock("../../state/server", () => ({
  primaryServerProvidersAtom: state.providers,
  primaryServerProvidersIgnoringCheckedAtAtom: state.providers,
}));

function Fixture() {
  return (
    <AppAtomRegistryProvider>
      <SidebarProviderUpdatePill />
    </AppAtomRegistryProvider>
  );
}

const checkedAt = "2026-10-19T03:00:00.000Z";

function provider(status: "running" | "succeeded" | "failed"): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "2.1.303",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    updateState: {
      status,
      startedAt: checkedAt,
      finishedAt: status === "running" ? null : "2026-10-19T04:00:00.000Z",
      message: status === "failed" ? "Update failed." : "Provider updated.",
      output: null,
    },
  };
}

function setup(providers: ServerProvider[]) {
  appAtomRegistry.set(state.providers, providers);
}

const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

// Fake timers move past the exit before any real transitionend can fire, like a skipped or
// cancelled transition in the app.
describe("SidebarProviderUpdatePill exit", () => {
  it("replaces a finished update's spinner with success, then dismisses it", async () => {
    setup([provider("running")]);
    await using screen = await render(<Fixture />);
    using _timers = fakeTimers();
    expect(screen.container.querySelector('[role="status"]')).not.toBeNull();

    setup([provider("succeeded")]);
    await screen.rerender(<Fixture />);
    await advance(180);
    expect(screen.container.textContent).toContain("Claude updated: v2.1.303");
    expect(screen.container.querySelector('[role="status"]')).toBeNull();

    await advance(3_000);
    await advance(180);
    expect(screen.container.textContent).toBe("");
  });

  it("remembers a dismissed failure even when the sidebar closes mid-exit", async () => {
    const failed = provider("failed");
    setup([failed]);
    await using screen = await render(<Fixture />);
    using _timers = fakeTimers();
    const dismiss = () =>
      screen.container
        .querySelector<HTMLButtonElement>('[aria-label="Dismiss provider update notice"]')!
        .click();
    expect(screen.container.textContent).toContain("Claude update failed");
    await act(dismiss);
    await screen.rerender(<Fixture key="reopened" />);
    expect(screen.container.textContent).toBe("");

    setup([
      {
        ...failed,
        updateState: { ...failed.updateState!, finishedAt: "2026-10-19T05:00:00.000Z" },
      },
    ]);
    await screen.rerender(<Fixture key="reopened" />);
    expect(screen.container.textContent).toContain("Claude update failed");
    await act(dismiss);
    await advance(200);
    expect(screen.container.textContent).toBe("");
    await screen.rerender(<Fixture key="after-exit" />);
    expect(screen.container.textContent).toBe("");

    appAtomRegistry.set(state.environment, "other");
    await screen.rerender(<Fixture key="other" />);
    expect(screen.container.textContent).toContain("Claude update failed");
  });
});
