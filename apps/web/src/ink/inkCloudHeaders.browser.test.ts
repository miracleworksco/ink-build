import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AUTHKIT_SESSION_STORAGE_KEY } from "@t3tools/client-runtime/relay";
import { expect, it, vi } from "vite-plus/test";

import { signedInAccount } from "../../test/inkAccount";
import { getInkCloudHeadersForHost, setInkApiPrepareFetchForTests } from "./inkApi";
import { fetchInkCloudStatus } from "./inkDiagnostics";
import { chooseInkUsername, previewInkPublish } from "./share/inkPublishApi";
import { updateInkShare } from "./share/inkShareApi";
import { useInkProcurementStore } from "./useInkProcurement";
import { downloadPublishedProject } from "./useInkProjectsHome";

const account = await vi.hoisted(async () =>
  (await import("../../test/inkAccount")).loadTestInkAccount(),
);
async function signIn() {
  localStorage.setItem(
    AUTHKIT_SESSION_STORAGE_KEY,
    JSON.stringify({
      ...account.config,
      ...signedInAccount.identity,
      accessToken: "personal",
      refreshToken: "",
      expiresAtMs: Date.UTC(2099, 0, 1),
    }),
  );
  await account.syncFromStorage();
  return {
    async [Symbol.asyncDispose]() {
      setInkApiPrepareFetchForTests(null);
      await account.signOut();
    },
  };
}

const config = "/api/ink/cloud/sync";
const status = "/api/ink/cloud/status";
const requestHost = EnvironmentId.make("operator");
const remote = { environmentId: requestHost, projectId: "p" };

it.each([true, false])(
  "omits the viewer's account across managed actions (configured %s)",
  async (configured) => {
    await using _account = await signIn();
    using token = vi.spyOn(account, "getAccessToken");
    const host = "https://operator.example";
    setInkApiPrepareFetchForTests(async ({ environmentId, path }) => ({
      url: host + path,
      httpBaseUrl: host,
      headers: { authorization: "Bearer " + environmentId },
    }));
    using calls = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (input) =>
        String(input) === host + config
          ? Response.json({ managed: true, configured })
          : Response.json({ error: "Disabled" }, { status: 403 }),
      );
    const signal = new AbortController().signal;
    await fetchInkCloudStatus(remote);
    await previewInkPublish(remote);
    await chooseInkUsername(remote, "designer");
    await updateInkShare(remote, signal, { create: "spacer" });
    await updateInkShare(remote, signal, { remove: "link" });
    await expect(
      downloadPublishedProject({
        requestHost,
        owner: "designer",
        project: "spacer",
        release: 1,
        origin: null,
      }),
    ).rejects.toThrow("Disabled");

    expect(token).not.toHaveBeenCalled();
    expect(calls.mock.calls.filter(([url]) => url !== host + config).map(([url]) => url)).toEqual(
      [
        status,
        "/api/ink/p/p/publish",
        "/api/ink/cloud/username",
        "/api/ink/p/p/share",
        "/api/ink/p/p/share/link",
        "/api/ink/home/open-published",
      ].map((path) => host + path),
    );
    for (const [, init] of calls.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer operator");
      expect(headers.has("x-ink-cloud-token")).toBe(false);
    }
  },
);

it("sends the account only with a live check, and drops its prices when it signs out", async () => {
  await using _account = await signIn();
  const packet = { summary: {}, handoffs: [], live_network_used: false };
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) =>
      input === config
        ? Response.json({ managed: false, configured: true })
        : Response.json({ available: true, planId: "plan", packet }),
    );
  const sent = () =>
    fetch.mock.calls.map(([url, init]) => [
      url,
      new Headers(init?.headers).get("x-ink-cloud-token"),
    ]);
  const store = useInkProcurementStore.getState;
  store().setTarget(null);
  useInkProcurementStore.setState({ revision: 1 });
  await store().loadPlan();
  expect(sent()).toEqual([["/api/ink/buy/plan", null]]);
  await store().runLive({ vendor: "DigiKey" });
  expect(sent().slice(1)).toEqual([
    [config, null],
    ["/api/ink/buy/plan", "personal"],
  ]);
  expect(store().plan).toMatchObject({ value: { mode: "vendor" } });

  await account.signOut();
  await expect.poll(() => store().plan).toMatchObject({ value: { mode: "catalog" } });
  expect(sent().at(-1)).toEqual(["/api/ink/buy/plan", null]);
  useInkProcurementStore.setState({ revision: null, plan: { status: "idle" } });
});

it("rechecks the default host before each call even with project sync disabled", async () => {
  await using _account = await signIn();
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ managed: false, configured: false }))
    .mockResolvedValueOnce(Response.json({ status: "ready" }))
    .mockResolvedValueOnce(Response.json({ managed: true, configured: false }))
    .mockResolvedValueOnce(Response.json({ status: "not-configured" }));
  await fetchInkCloudStatus();
  await fetchInkCloudStatus();
  expect(
    fetch.mock.calls.map(([url, init]) => [
      url,
      new Headers(init?.headers).get("x-ink-cloud-token"),
    ]),
  ).toEqual([
    [config, null],
    [status, "personal"],
    [config, null],
    [status, null],
  ]);
  expect(fetch.mock.calls[1]?.[1]?.redirect).toBe("error");
});

it.each([404, 200])("recognizes a personal server predating sync (HTTP %s)", async (code) => {
  await using _account = await signIn();
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response("<html>Ink Build</html>", { status: code }))
    .mockResolvedValueOnce(
      Response.json({
        configured: true,
        authSource: "none",
        status: "signed-out",
        endpoint: "https://inkbuild.com/api/v1",
      }),
    );
  expect(await getInkCloudHeadersForHost(null)).toEqual({ "x-ink-cloud-token": "personal" });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([config, status]);
  expect(
    fetch.mock.calls.every(([, init]) => !new Headers(init?.headers).has("x-ink-cloud-token")),
  ).toBe(true);
});

it("shows an older server's disabled Cloud status without an account token", async () => {
  await using _account = await signIn();
  using token = vi.spyOn(account, "getAccessToken");
  const disabled = { configured: false, status: "not-configured", endpoint: null };
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) =>
      input === config ? new Response(null, { status: 404 }) : Response.json(disabled),
    );
  expect(await fetchInkCloudStatus(null)).toEqual(disabled);
  expect(
    fetch.mock.calls.every(([, init]) => !new Headers(init?.headers).has("x-ink-cloud-token")),
  ).toBe(true);
  expect(token).not.toHaveBeenCalled();
});

it("never guesses account access after a failed probe or unknown response", async () => {
  await using _account = await signIn();
  using token = vi.spyOn(account, "getAccessToken");
  using fetch = vi
    .spyOn(globalThis, "fetch")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ error: "down" }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ managed: "false" }))
    .mockResolvedValueOnce(Response.json({ managed: false }))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(Response.json({ configured: false, endpoint: null }));
  for (let i = 0; i < 5; i++) await expect(getInkCloudHeadersForHost(null)).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(6);
  expect(token).not.toHaveBeenCalled();
});
