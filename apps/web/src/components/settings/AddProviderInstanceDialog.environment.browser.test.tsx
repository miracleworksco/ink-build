import type { AcpRegistrySearchAgent } from "@t3tools/contracts/acpRegistry";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";

const actions = vi.hoisted(() => ({
  toast: vi.fn(),
  onOpenChange: vi.fn(),
  canManageProviders: true,
}));
const settingsHooks = vi.hoisted(() => ({
  read: vi.fn(() => ({ providerInstances: {} })),
  mutate: vi.fn(),
  update: vi.fn(),
  useMutation: vi.fn(),
}));
const preparedAgent = vi.hoisted((): AcpRegistrySearchAgent => ({
  id: "kilo",
  name: "Kilo Code",
  version: "4.2.0",
  description: "Kilo ACP agent",
  authors: ["Kilo"],
  license: "Apache-2.0",
  website: null,
  repository: null,
  icon: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
  distribution: "binary",
  integrity: "sha256",
}));

vi.mock(import("@t3tools/client-runtime/state/runtime"), async (original) => ({
  ...(await original()),
  squashAtomCommandFailure: () => new Error("The settings update failed."),
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useUpdateEnvironmentSettings: () => settingsHooks.update,
  useEnvironmentSettings: settingsHooks.read as never,
  usePersistEnvironmentProviderInstanceMutation: settingsHooks.useMutation as never,
}));
vi.mock(import("../../state/session"), async (original) => {
  const hasScope = (environmentId: EnvironmentId, scope: string) =>
    environmentId === "remote-device" && scope === "providers:manage" && actions.canManageProviders;
  return {
    ...(await original()),
    useEnvironmentScope: hasScope as never,
    readEnvironmentScope: hasScope as never,
  };
});
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: actions.toast } };
});
vi.mock(import("./AcpRegistrySearchStep"), async (original) => ({
  ...(await original()),
  AcpRegistrySearchStep: ((props: {
    onPrepared: (agent: AcpRegistrySearchAgent) => void;
    onManualConfiguration: () => void;
    onLocalConfiguration: () => void;
  }) => (
    <div>
      <button type="button" onClick={() => props.onPrepared(preparedAgent)}>
        Use Kilo Code
      </button>
      <button type="button" onClick={props.onManualConfiguration}>
        Enter registry agent
      </button>
      <button type="button" onClick={props.onLocalConfiguration}>
        Use local command
      </button>
    </div>
  )) as never,
}));
vi.mock(import("./ProviderWizardAuthenticationStep"), async (original) => ({
  ...(await original()),
  ProviderWizardAuthenticationStep: (props: {
    environmentId: string;
    instanceId: string;
    onFinish: () => void;
  }) => (
    <section aria-label="Sign-in step">
      {props.environmentId}/{props.instanceId}
      <button type="button" onClick={props.onFinish}>
        Finish sign-in
      </button>
    </section>
  ),
}));

import { UsageLimitSourceDialog } from "./AddUsageLimitSourceDialog";
import { AddProviderInstanceDialog } from "./AddProviderInstanceDialog";

const remoteEnvironmentId = EnvironmentId.make("remote-device");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const dialog = () => (
  <AddProviderInstanceDialog
    open
    environmentId={remoteEnvironmentId}
    environmentLabel="Remote device"
    onOpenChange={actions.onOpenChange}
  />
);
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}
const click = (label: string) => act(async () => button(label).click());
const input = (selector: string) => {
  const found = document.querySelector<HTMLInputElement>(selector);
  expect(found, selector).not.toBeNull();
  return found!;
};
async function type(selector: string, value: string) {
  await userEvent.fill(input(selector), value);
  await act(async () => input(selector).blur());
}
const choose = (provider: string) =>
  page.getByRole("radio").getByText(provider, { exact: true }).click();
const signInStep = () => document.querySelector('[aria-label="Sign-in step"]');

function setup() {
  actions.canManageProviders = true;
  actions.toast.mockReset();
  actions.onOpenChange.mockReset();
  settingsHooks.read.mockReset().mockReturnValue({ providerInstances: {} });
  settingsHooks.update.mockReset();
  settingsHooks.mutate.mockReset().mockResolvedValue({ _tag: "Success", value: {} });
  settingsHooks.useMutation.mockReset().mockReturnValue(settingsHooks.mutate);
}

describe("AddProviderInstanceDialog environment routing", () => {
  it("chooses an unused identity for another account without replacing configured instances", async () => {
    setup();
    settingsHooks.read.mockReturnValue({
      providerInstances: { codex_2: { driver: "codex", enabled: false } },
    });
    await using _screen = await render(dialog());
    await choose("Codex");
    await click("Next");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "codex_3",
      instance: {
        driver: "codex",
        enabled: true,
        displayName: "Codex 3",
        config: { setupMode: "existing" },
      },
    });
  });

  // regression: #2813 the wizard advanced past an invalid instance id
  it("opens Advanced on an invalid ID, then keeps a failed save open with its reason", async () => {
    setup();
    settingsHooks.mutate.mockResolvedValueOnce({ _tag: "Failure" });
    await using _screen = await render(dialog());
    await choose("Claude");
    await click("Next");
    await click("Advanced");
    await type("#add-provider-instance-id", "1 bad id");
    await click("Advanced");
    await click("Add provider");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();
    expect(button("Advanced").getAttribute("aria-expanded")).toBe("true");
    const id = input("#add-provider-instance-id");
    expect(document.activeElement).toBe(id);
    expect(id.getAttribute("aria-invalid")).toBe("true");
    expect(id.getAttribute("aria-describedby")?.split(" ")).toContain(
      "add-provider-instance-id-error",
    );

    await type("#add-provider-instance-id", "claude_work");
    await userEvent.fill(input("#add-provider-claudeAgent-binaryPath"), "/opt/claude");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain("The settings update failed."),
    );
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "claude_work",
      instance: {
        driver: "claudeAgent",
        enabled: true,
        displayName: "Claude 2",
        config: { binaryPath: "/opt/claude" },
      },
    });
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(actions.toast).not.toHaveBeenCalled();

    await click("Back");
    await click("Next");
    expect(input("#add-provider-instance-id").value).toBe("claude_work");
  });

  it("awaits an atomic create before closing and retains prepared ACP metadata", async () => {
    setup();
    const mutation = deferred<{ readonly _tag: "Success"; readonly value: unknown }>();
    settingsHooks.mutate.mockReturnValueOnce(mutation.promise);
    await using _screen = await render(dialog());
    await click("Use Kilo Code");

    expect(document.body.textContent).toContain("Version 4.2.0");
    await click("Add provider");
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_kilo_code",
      instance: {
        driver: ProviderDriverKind.make("acpRegistry"),
        enabled: true,
        displayName: "Kilo Code",
        config: {
          agentId: "kilo",
          distribution: "auto",
          registryIconUrl: "https://cdn.agentclientprotocol.com/registry/v1/latest/kilo.svg",
        },
      },
    });
    expect(signInStep()).toBeNull();

    await act(async () => mutation.resolve({ _tag: "Success", value: {} }));
    expect(actions.onOpenChange).not.toHaveBeenCalled();
    expect(signInStep()?.textContent).toContain("remote-device/acpRegistry_kilo_code");
    expect(settingsHooks.mutate).toHaveBeenCalledTimes(1);
    await click("Finish sign-in");
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("creates a local command in the selected environment without a sign-in step", async () => {
    setup();
    await using _screen = await render(dialog());
    await click("Use local command");
    await type("#add-provider-label", "Deepseek Harness");
    await click("Add provider");
    expect(document.body.textContent).toContain("Enter the command that starts the agent.");
    expect(settingsHooks.mutate).not.toHaveBeenCalled();

    await type("#add-provider-command-commandPath", "dsh");
    const commandArgs = ["--profile", "acp", " literal $(value) ; ", ""];
    for (const [index, argument] of commandArgs.entries()) {
      await click("Add argument");
      if (argument) await type(`input[aria-label="Argument ${index + 1}"]`, argument);
    }
    await click("Advanced");
    await click("Add variable");
    await type('input[aria-label="Environment variable name 1"]', "DSH_PROFILE");
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Mark environment variable DSH_PROFILE as sensitive"]',
        )!
        .click(),
    );
    await type('input[aria-label="Environment variable value 1"]', "work");
    await click("Add provider");

    expect(settingsHooks.useMutation).toHaveBeenCalledWith(remoteEnvironmentId);
    expect(settingsHooks.mutate).toHaveBeenCalledWith({
      operation: "create",
      instanceId: "acpRegistry_deepseek_harness",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Deepseek Harness",
        config: { source: "local", commandPath: "dsh", commandArgs },
        environment: [
          expect.objectContaining({ name: "DSH_PROFILE", value: "work", sensitive: false }),
        ],
      },
    });
    expect(actions.onOpenChange).toHaveBeenCalledWith(false);
    expect(actions.toast).toHaveBeenCalledWith({
      type: "success",
      title: "Deepseek Harness added",
    });
    expect(signInStep()).toBeNull();
  });
});

it("keeps the endpoint available for retry until the server saves it", async () => {
  setup();
  const { update } = settingsHooks;
  const close = vi.fn();
  await using _screen = await render(
    <UsageLimitSourceDialog
      environmentId={remoteEnvironmentId}
      environmentLabel="Remote device"
      target={{ kind: "http", saved: null }}
      sources={{}}
      onClose={close}
    />,
  );
  const url = page.getByLabelText("Endpoint URL");
  const add = page.getByRole("button", { name: "Add source" });
  await userEvent.fill(url, "example.com/quota");
  await expect.element(url).toHaveAttribute("aria-invalid", "true");
  await expect.element(add).toBeDisabled();
  await userEvent.fill(url, "https://example.com/quota");
  await click("Add source");
  expect(close).not.toHaveBeenCalled();
  await act(async () => update.mock.calls[0]![1].onFailed());
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(url).toHaveValue("https://example.com/quota");
  await click("Add source");
  await act(async () => update.mock.calls[1]![1].onSaved());
  expect(close).toHaveBeenCalledOnce();
});

it("flags invalid hub URLs and keeps credentials out of the URL", async () => {
  setup();
  await using _screen = await render(
    <UsageLimitSourceDialog
      environmentId={remoteEnvironmentId}
      environmentLabel="Remote device"
      sources={{}}
      target={{ kind: "cliproxy", saved: null }}
      onClose={actions.onOpenChange}
    />,
  );
  const url = page.getByLabelText("Hub URL");
  await userEvent.fill(url, "hub.example.com");
  await expect.element(url).toHaveAttribute("aria-invalid", "true");
  await userEvent.fill(url, "https://user@hub.example.com");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Enter an http:// or https:// URL without a user name or password.");
  await userEvent.fill(url, "https://hub.example.com");
  await expect.element(url).toHaveAttribute("aria-invalid", "false");
  await expect.element(page.getByRole("button", { name: "Add source" })).toBeDisabled();
});
