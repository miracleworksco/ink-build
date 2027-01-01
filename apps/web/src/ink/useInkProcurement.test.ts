import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { InkApiTarget, InkJsonAnswer } from "./inkApi";
import { bomReportOf, planStateOf, useInkProcurementStore } from "./useInkProcurement";
import { useInkViewerStore } from "./viewer/viewerStore";

interface PendingRequest {
  readonly url: string;
  readonly body: Record<string, unknown> | undefined;
  readonly target: InkApiTarget | null;
  readonly resolve: (answer: InkJsonAnswer) => void;
  readonly reject: (error: unknown) => void;
}

const requests: PendingRequest[] = [];

const account = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let user: string | null = null;
  return {
    headers: async (): Promise<Record<string, string>> => ({}),
    signInAs(next: string | null) {
      user = next;
      for (const listener of listeners) listener();
    },
    getState: () =>
      user === null ? { _tag: "SignedOut" } : { _tag: "SignedIn", identity: { userId: user } },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("../cloud/inkAccount", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../cloud/inkAccount")>()),
  inkAccount: account,
}));

vi.mock("./inkApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./inkApi")>()),
  getInkCloudHeadersForHost: () => account.headers(),
  inkJsonRequest: (
    url: string,
    body: Record<string, unknown> | undefined,
    target: InkApiTarget | null,
  ) =>
    new Promise<InkJsonAnswer>((resolve, reject) => {
      requests.push({ url, body, target, resolve, reject });
    }),
}));

const ENV = "env-local" as EnvironmentId;
const PROJECT_A: InkApiTarget = { environmentId: ENV, projectId: "alpha" };
const PROJECT_B: InkApiTarget = { environmentId: ENV, projectId: "beta" };

const ok = (body: Record<string, unknown>): InkJsonAnswer => ({ ok: true, status: 200, body });
const packetAnswer = (name: string) =>
  ok({
    planId: name,
    packet: { summary: {}, assembly_name: name, handoffs: [], live_network_used: false },
  });
const bomAnswer = (name: string) => ok({ report: { assembly_name: name, buy_by_vendor: [] } });
const shopAnswer = (name: string) => ok({ source: "active", profile: { name, capabilities: [] } });

/** The oldest pending request of a kind, optionally for one project. */
function take(kind: "bom" | "plan" | "live" | "shop" | "export", projectId?: string) {
  const index = requests.findIndex((request) => {
    if (projectId !== undefined && request.target?.projectId !== projectId) return false;
    if (kind === "bom") return request.url.startsWith("/api/ink/bom");
    if (kind === "shop") return request.url.startsWith("/api/ink/shop-profile");
    if (kind === "export") return request.url === "/api/ink/buy/export";
    if (request.url !== "/api/ink/buy/plan") return false;
    if (kind === "plan") return request.body?.live === false;
    return (
      request.body?.live === true ||
      (request.body?.liveCatalog === true && request.body?.refresh === true)
    );
  });
  if (index < 0) throw new Error(`No pending ${kind} request for ${projectId ?? "any project"}`);
  return requests.splice(index, 1)[0]!;
}

/** Lets awaited answers and their follow-up `.then` chains run. */
async function settle() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

const store = () => useInkProcurementStore.getState();
const pending = (url: string) => requests.filter((request) => request.url.startsWith(url));
const planName = () => planStateOf(store().plan)?.packet.assembly_name ?? null;

/** Opens `target` at `revision` with its BOM and catalog plan loaded. */
async function openModel(target: InkApiTarget, revision: number) {
  store().setTarget(target);
  store().setRevision(revision);
  take("shop", target.projectId!).resolve(shopAnswer(`${target.projectId} shop`));
  take("bom", target.projectId!).resolve(bomAnswer(`${target.projectId} r${revision}`));
  await settle();
  take("plan", target.projectId!).resolve(packetAnswer(`${target.projectId} r${revision}`));
  await settle();
  expect(planName()).toBe(`${target.projectId} r${revision}`);
}

beforeEach(() => {
  account.headers = async () => ({});
  account.signInAs(null);
  requests.length = 0;
  useInkViewerStore.setState({ engineState: null });
  store().setTarget(null);
  useInkProcurementStore.setState({ revision: null });
});

describe("useInkProcurementStore across project switches", () => {
  it("asks only once on a double click and releases the prompt on cancel", async () => {
    await openModel(PROJECT_A, 1);
    const confirmUpload = vi.fn(async () => false);
    await Promise.all([store().runLive({ confirmUpload }), store().runLive({ confirmUpload })]);
    expect(confirmUpload).toHaveBeenCalledTimes(1);
    await store().runLive({ confirmUpload });
    expect(confirmUpload).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(0);
  });

  it("drops project A's shop profile when it lands after switching to project B", async () => {
    store().setTarget(PROJECT_A);
    void store().loadShop();
    store().setTarget(PROJECT_B);

    take("shop", "alpha").resolve(shopAnswer("Alpha shop"));
    await settle();
    expect(store().shop).toBeNull();

    void store().loadShop();
    take("shop", "beta").resolve(shopAnswer("Beta shop"));
    await settle();
    expect(store().shop?.name).toBe("Beta shop");
  });

  it("drops project A's live prices, success or failure, after switching to project B", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive();
    await openModel(PROJECT_B, 1);
    void store().runLive();
    const liveB = take("live", "beta");

    take("live", "alpha").resolve(packetAnswer("alpha live"));
    await settle();
    expect(planName()).toBe("beta r1");
    expect(store().live).toEqual({ status: "running", vendor: null });

    liveB.resolve(packetAnswer("beta live"));
    await settle();
    expect(planName()).toBe("beta live");
    expect(store().live).toEqual({ status: "idle" });
  });

  it("never stamps project A's network failure onto project B", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ vendor: "McMaster-Carr" });
    await openModel(PROJECT_B, 1);

    take("live", "alpha").reject(new Error("vendor timeout"));
    await settle();

    expect(store().live).toEqual({ status: "idle" });
  });

  it("never shows project A's saved order packet on project B", async () => {
    await openModel(PROJECT_A, 1);
    void store().exportPacket();
    await openModel(PROJECT_B, 1);

    take("export", "alpha").resolve(ok({ available: true, relativeDir: "orders/a", dir: "/a" }));
    await settle();
    expect(store().exported).toEqual({ status: "idle" });

    void store().exportPacket();
    take("export", "beta").reject(new Error("disk full"));
    await settle();
    expect(store().exported).toMatchObject({ status: "error" });
  });
});

describe("useInkProcurementStore live checks", () => {
  const SHOWN = {
    instanceId: "engine-a",
    fileAbs: "/work/alpha/shade.ink",
    bundleRevision: 7,
    sourceFingerprint: "abc",
  };
  const REFUSED = "The model changed before the live check started. Try again.";

  it("names the model the buyer agreed to send, and only on a live check", async () => {
    useInkViewerStore.setState({ engineState: SHOWN });
    store().setTarget(PROJECT_A);
    store().setRevision(7);
    take("shop", "alpha").resolve(shopAnswer("alpha shop"));
    take("bom", "alpha").resolve(bomAnswer("alpha r7"));
    await settle();
    const catalog = take("plan", "alpha");
    // Opening Parts asks no supplier.
    expect(catalog.body).toEqual({ live: false, refresh: false });
    catalog.resolve(packetAnswer("alpha r7"));
    await settle();

    let agree: (yes: boolean) => void = () => undefined;
    const confirmUpload = () => new Promise<boolean>((resolve) => (agree = resolve));
    void store().runLive({ confirmUpload });
    agree(true);
    await settle();
    const live = take("live", "alpha");
    expect(live.body).toEqual({
      live: true,
      refresh: false,
      expectedFileAbs: SHOWN.fileAbs,
      expectedRevision: 7,
      expectedInstanceId: "engine-a",
      expectedSourceFingerprint: "abc",
    });

    // The server already showed another model: nothing was sent, and the previous packet must retire.
    live.resolve({ ok: false, status: 409, body: { error: REFUSED, stalePlan: true } });
    await settle();
    expect(store().plan).toEqual({ status: "error", error: REFUSED });
    expect(store().liveAgreed).toBe(false);
  });

  it("retires a draft cart on a model conflict even before the viewer hears of the edit", async () => {
    useInkViewerStore.setState({ engineState: SHOWN });
    await openModel(PROJECT_A, 7);
    void store().runLive({ vendor: "OSH Cut" });
    take("live").resolve(packetAnswer("draft"));
    await settle();
    expect(planName()).toBe("draft");
    void store().runLive({ vendor: "OSH Cut", refresh: true });
    take("live").resolve({ ok: false, status: 409, body: { error: REFUSED, stalePlan: true } });
    await settle();
    expect(planName()).toBeNull();
    expect(store().plan).toEqual({ status: "error", error: REFUSED });
  });

  it("keeps an earlier revision's parts outdated until parts asked for since land", async () => {
    useInkViewerStore.setState({ engineState: SHOWN });
    await openModel(PROJECT_A, 7);
    expect(store().partsOutdated).toBe(false);

    // An edit, and a shop setting saved while it rebuilds: nothing to read parts from yet.
    store().retireRevision({ keepParts: true });
    expect(store()).toMatchObject({ partsOutdated: true, bom: { status: "loading" } });
    void store().refreshShop();
    await settle();
    expect(pending("/api/ink/bom")).toHaveLength(0);

    // Its order lands before its parts do.
    store().setRevision(8);
    void store().loadPlan();
    take("plan").resolve(packetAnswer("r8"));
    await settle();
    expect(planName()).toBe("r8");
    expect(store().partsOutdated).toBe(true);
    take("bom").resolve(bomAnswer("r8"));
    await settle();
    expect(store()).toMatchObject({ partsOutdated: false, bom: { status: "ready" } });
  });

  it("treats the parts as outdated on a model conflict, until a retry reads them again", async () => {
    useInkViewerStore.setState({ engineState: SHOWN });
    await openModel(PROJECT_A, 7);
    void store().runLive({ vendor: "OSH Cut" });
    // Parts already on their way cannot answer for the files that changed.
    void store().loadBom();
    take("live").resolve({ ok: false, status: 409, body: { error: REFUSED, stalePlan: true } });
    await settle();
    take("bom").resolve(bomAnswer("r7"));
    await settle();
    expect(store().partsOutdated).toBe(true);

    // Parts closed and opened again.
    store().warm();
    take("shop").resolve(shopAnswer("alpha shop"));
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    take("bom").resolve(bomAnswer("r7 again"));
    await settle();
    take("plan").resolve(packetAnswer("r7 again"));
    await settle();
    expect(store()).toMatchObject({ partsOutdated: false, bom: { status: "ready" } });
  });

  it("drops an earlier revision's parts when the next ones fail to load", async () => {
    await openModel(PROJECT_A, 7);
    store().retireRevision({ keepParts: true });
    store().setRevision(8);
    take("bom").resolve({ ok: false, status: 502, body: { error: "Ink stopped" } });
    await settle();
    expect(store()).toMatchObject({
      partsOutdated: false,
      bom: { status: "error", error: "Ink stopped" },
    });
  });

  it("does not carry a yes over to the model the engine shows next", async () => {
    useInkViewerStore.setState({ engineState: SHOWN });
    await openModel(PROJECT_A, 7);
    let agree: (yes: boolean) => void = () => undefined;
    const confirmUpload = () => new Promise<boolean>((resolve) => (agree = resolve));
    void store().runLive({ confirmUpload });

    // The engine's news arrives while the question is still open.
    useInkViewerStore.setState({ engineState: { ...SHOWN, bundleRevision: 8 } });
    agree(true);
    await settle();

    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    expect(store().liveAgreed).toBe(false);
  });
});

describe("useInkProcurementStore across model revisions", () => {
  it("drops a catalog plan from the previous revision that lands after the new one opens", async () => {
    await openModel(PROJECT_A, 1);
    void store().loadPlan({ refresh: true });
    store().setRevision(2);

    take("plan", "alpha").resolve(packetAnswer("alpha r1 refresh"));
    await settle();
    expect(store().plan).toEqual({ status: "idle" });

    take("shop", "alpha").resolve(shopAnswer("Alpha shop"));
    take("bom", "alpha").resolve(bomAnswer("alpha r2"));
    await settle();
    take("plan", "alpha").resolve(packetAnswer("alpha r2"));
    await settle();
    expect(planName()).toBe("alpha r2");
  });

  it("drops live prices and a saved packet from the previous revision", async () => {
    await openModel(PROJECT_A, 1);
    void store().exportPacket();
    void store().runLive();
    store().setRevision(2);

    take("live", "alpha").reject(new Error("vendor timeout"));
    take("export", "alpha").resolve(ok({ available: true, relativeDir: "orders/a", dir: "/a" }));
    await settle();

    expect(store().live).toEqual({ status: "idle" });
    expect(store().exported).toEqual({ status: "idle" });
    expect(store().plan).toEqual({ status: "idle" });
  });

  it("only plans the latest revision when an older BOM pre-warm settles late", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    store().setRevision(2);

    const [bom1, bom2] = [take("bom", "alpha"), take("bom", "alpha")];
    bom2.resolve(bomAnswer("alpha r2"));
    bom1.resolve(bomAnswer("alpha r1"));
    await settle();

    expect(requests.filter((request) => request.url === "/api/ink/buy/plan")).toHaveLength(1);
    expect(store().bom).toMatchObject({ status: "ready", value: { assembly_name: "alpha r2" } });
  });

  it("does not re-plan when a focus refresh outlives the revision it started on", async () => {
    await openModel(PROJECT_A, 1);
    void store().refreshShop();
    store().setRevision(2);

    const plans = () => requests.filter((request) => request.url === "/api/ink/buy/plan");
    take("shop", "alpha").resolve(shopAnswer("Alpha shop"));
    take("bom", "alpha").resolve(bomAnswer("alpha r1"));
    await settle();
    expect(plans()).toHaveLength(0);

    take("shop", "alpha").resolve(shopAnswer("Alpha shop"));
    take("bom", "alpha").resolve(bomAnswer("alpha r2"));
    await settle();
    expect(plans()).toHaveLength(1);
  });
});

describe("useInkProcurementStore within one revision", () => {
  it("keeps the confirmed quote when a catalog refresh started earlier lands after it", async () => {
    await openModel(PROJECT_A, 1);
    void store().loadPlan();
    void store().runLive({ confirmUpload: async () => true });
    await settle();

    take("live", "alpha").resolve(packetAnswer("alpha live"));
    await settle();
    take("plan", "alpha").resolve(packetAnswer("alpha catalog"));
    await settle();

    expect(planName()).toBe("alpha live");
    expect(planStateOf(store().plan)?.mode).toBe("quotes");
  });

  it("keeps a manual catalog price check distinct from a fabrication quote", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive();
    expect(store().live).toEqual({ status: "running", vendor: null });

    // Nobody agreed to uploads, so the whole-order check only reads store prices.
    const live = take("live", "alpha");
    expect(live.body).toEqual({ liveCatalog: true, refresh: true });
    live.resolve(packetAnswer("alpha live"));
    await settle();
    await store().loadPlan();
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);

    expect(planName()).toBe("alpha live");
    expect(planStateOf(store().plan)?.mode).toBe("prices");
    expect(store().live).toEqual({ status: "idle" });
  });

  it("asks one vendor live without a prompt, on top of the plan on screen", async () => {
    useInkViewerStore.setState({
      engineState: { fileAbs: "/proj/a.ink", bundleRevision: 1 } as never,
    });
    await openModel(PROJECT_A, 1);
    const confirmUpload = vi.fn(async () => false);
    void store().runLive({ vendor: "OSH Cut", confirmUpload });
    expect(confirmUpload).not.toHaveBeenCalled();
    expect(store().live).toEqual({ status: "running", vendor: "OSH Cut" });

    const osh = take("live", "alpha");
    expect(osh.body).toEqual({
      live: true,
      liveVendor: "OSH Cut",
      refresh: false,
      basePlanId: "alpha r1",
      expectedFileAbs: "/proj/a.ink",
      expectedRevision: 1,
    });
    osh.resolve(
      ok({ ...packetAnswer("osh live").body, liveVendor: "OSH Cut", liveScope: "vendor" }),
    );
    await settle();
    expect(planName()).toBe("osh live");
    expect(planStateOf(store().plan)?.mode).toBe("vendor");
    // Asking one vendor is not consent for the whole order.
    expect(store().liveAgreed).toBe(false);

    // The next vendor builds on the OSH Cut plan, so the server keeps that quote.
    void store().runLive({ vendor: "SendCutSend" });
    const next = take("live", "alpha");
    expect(next.body).toMatchObject({ liveVendor: "SendCutSend", basePlanId: "osh live" });
    // An `ink` without single-vendor quotes priced every vendor: a whole-order check.
    next.resolve(ok({ ...packetAnswer("all live").body, liveScope: "order" }));
    await settle();
    expect(planStateOf(store().plan)?.mode).toBe("quotes");
  });

  it("keeps saving open after one vendor's quote fails", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ vendor: "OSH Cut" });
    take("live", "alpha").resolve({ ok: false, status: 502, body: { error: "OSH Cut is down" } });
    await settle();
    expect(store().live).toEqual({ status: "failed", error: "OSH Cut is down", vendor: "OSH Cut" });
    void store().exportPacket();
    expect(take("export", "alpha").body).toMatchObject({ planId: "alpha r1" });
  });

  it("keeps the order when a quote's model check fails without the model changing", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ vendor: "OSH Cut" });
    const error = "Use relative imports before requesting a live quote.";
    take("live", "alpha").resolve({ ok: false, status: 409, body: { error } });
    await settle();
    expect(planName()).toBe("alpha r1");
    expect(store().live).toEqual({ status: "failed", error, vendor: "OSH Cut" });
  });

  it("reports this revision's own price check failure", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ vendor: "McMaster-Carr" });

    take("live", "alpha").reject(new Error("vendor timeout"));
    await settle();

    expect(store().live).toMatchObject({ status: "failed", vendor: "McMaster-Carr" });
  });
});

describe("useInkProcurementStore background refreshes", () => {
  it("waits for the pending parts list before planning, even if Parts opens again", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    store().warm();
    store().warm();
    expect(pending("/api/ink/bom")).toHaveLength(1);
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    take("bom", "alpha").resolve(bomAnswer("alpha r1"));
    await settle();
    expect(pending("/api/ink/buy/plan")).toHaveLength(1);
  });

  it.each(["failed", "delayed"])("rechecks stock after a %s initial profile", async (first) => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    const profile = take("shop");
    if (first === "failed") profile.reject(new Error("offline"));
    take("bom").resolve(bomAnswer("empty"));
    await settle();
    take("plan").resolve(packetAnswer("empty"));
    await settle();

    void store().loadShop();
    take("shop").resolve(shopAnswer("stocked"));
    await settle();
    expect(store().partsOutdated).toBe(true);
    expect(planName()).toBeNull();
    take("bom").resolve(bomAnswer("stocked"));
    await settle();
    take("plan").resolve(packetAnswer("stocked"));
    if (first === "delayed") profile.resolve(shopAnswer("empty"));
    await settle();
    expect(store().shop?.name).toBe("stocked");
    expect(planName()).toBe("stocked");
    expect(requests).toHaveLength(0);
  });

  it("replaces a pending first list when a profile check finds new stock", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    take("shop").resolve(shopAnswer("Old stock"));
    await settle();
    const old = take("bom");
    void store().loadShop();
    take("shop").resolve(shopAnswer("New stock"));
    await settle();
    take("bom").resolve(bomAnswer("new"));
    await settle();
    old.resolve(bomAnswer("old"));
    await settle();
    expect(bomReportOf(store().bom)?.assembly_name).toBe("new");
    expect(pending("/api/ink/buy/plan")).toHaveLength(1);
  });

  it("replaces the list and plan when reopening Parts finds a changed bench", async () => {
    await openModel(PROJECT_A, 1);
    store().warm();
    take("shop").resolve(shopAnswer("Different stock"));
    await settle();
    expect(planName()).toBeNull();
    expect(store().partsOutdated).toBe(true);
    take("bom").resolve(bomAnswer("new stock"));
    await settle();
    take("plan").resolve(packetAnswer("new stock"));
    await settle();
    expect(store().partsOutdated).toBe(false);
    expect(planName()).toBe("new stock");
  });

  it("recovers when the changed bench answers after a new revision's order", async () => {
    await openModel(PROJECT_A, 1);
    store().setRevision(2);
    take("bom").resolve(bomAnswer("r2"));
    await settle();
    take("plan").resolve(packetAnswer("r2"));
    await settle();
    take("shop").resolve(shopAnswer("Different stock"));
    await settle();
    expect(store().partsOutdated).toBe(true);
    take("bom").resolve(bomAnswer("r2 updated"));
    await settle();
    take("plan").resolve(packetAnswer("r2 updated"));
    await settle();
    expect(planName()).toBe("r2 updated");
  });

  it.each(["pending", "ready", "retry", "refresh"])(
    "replans for changed stock during fallback (%s)",
    async (phase) => {
      await openModel(PROJECT_A, 1);
      if (phase === "refresh") void store().refreshShop();
      else store().setRevision(2);
      take("shop").resolve(shopAnswer("alpha shop"));
      take("bom").reject(new Error("engine busy"));
      await settle();
      const fallback = take("plan");
      if (phase === "ready") {
        fallback.resolve(packetAnswer("recovered"));
        await settle();
      }
      store().warm();
      const shown = phase === "refresh" ? "alpha r1" : null;
      expect(planName()).toBe(phase === "ready" ? "recovered" : shown);
      if (phase !== "ready") expect(pending("/api/ink/bom")).toHaveLength(0);
      const shop = take("shop");
      if (phase === "retry") {
        fallback.reject(new Error("order busy"));
        await settle();
        void store().retryLoad();
      }
      shop.resolve(shopAnswer("Different stock"));
      await settle();
      expect(planName()).toBeNull();
      if (phase === "retry") take("bom").reject(new Error("old list"));
      take("bom").resolve(bomAnswer("new stock"));
      await settle();
      take("plan").resolve(packetAnswer("new stock"));
      await settle();
      if (phase === "pending" || phase === "refresh") fallback.resolve(packetAnswer("old stock"));
      await settle();
      expect(planName()).toBe("new stock");
    },
  );

  it("never starts a plan for a list overtaken by a bench refresh", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    const first = take("bom");
    void store().refreshShop();
    first.resolve(bomAnswer("old"));
    await settle();
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    take("shop").resolve(shopAnswer("first"));
    take("shop").resolve(shopAnswer("current"));
    take("bom").resolve(bomAnswer("current"));
    await settle();
    expect(pending("/api/ink/buy/plan")).toHaveLength(1);
  });

  it("never lets a late pre-warm plan replace a live quote that already landed", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    // Force a competing early plan even though opening Parts now waits for the list.
    void store().loadPlan();
    take("plan", "alpha").resolve(packetAnswer("alpha warm"));
    await settle();
    void store().runLive();
    take("live", "alpha").resolve(packetAnswer("alpha live"));
    await settle();

    take("shop", "alpha").resolve(shopAnswer("Alpha shop"));
    take("bom", "alpha").resolve(bomAnswer("alpha r1"));
    await settle();

    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    expect(planName()).toBe("alpha live");
  });

  it("invalidates a live plan and consent on a profile change", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ confirmUpload: async () => true });
    await settle();
    take("live").resolve(packetAnswer("live-plan"));
    await settle();
    void store().refreshShop();
    take("shop").resolve(shopAnswer("Updated shop"));
    take("bom").resolve(bomAnswer("updated"));
    await settle();
    expect(store().liveAgreed).toBe(false);
    expect(planName()).toBeNull();
    take("plan").resolve(packetAnswer("updated"));
    await settle();
    expect(planName()).toBe("updated");
  });

  it("drops one account's live prices, and any on their way, when it signs out", async () => {
    await openModel(PROJECT_A, 1);
    store().dropLivePrices();
    expect(planName()).toBe("alpha r1");
    void store().runLive({ vendor: "Fabworks" });
    take("live").resolve(packetAnswer("private cart"));
    await settle();
    expect(planStateOf(store().plan)?.mode).toBe("vendor");
    void store().runLive({ vendor: "OSH Cut" });

    store().dropLivePrices();
    expect(planName()).toBeNull();
    take("live").resolve(packetAnswer("late private cart"));
    take("plan").resolve(packetAnswer("offline"));
    await settle();
    expect(planName()).toBe("offline");
    expect(planStateOf(store().plan)?.mode).toBe("catalog");
  });

  it("asks once per vendor and revision before sending, and sends nothing on a no", async () => {
    await openModel(PROJECT_A, 1);
    const ask = vi.fn(async () => false);
    const quote = (key: string) => store().runLive({ vendor: "OSH Cut", consent: { key, ask } });
    await quote("files:OSH Cut");
    expect(requests).toHaveLength(0);
    ask.mockResolvedValue(true);
    void quote("files:OSH Cut");
    await settle();
    take("live").resolve(packetAnswer("quoted"));
    await settle();
    void quote("files:OSH Cut");
    await settle();
    take("live").resolve(packetAnswer("again"));
    await settle();
    expect(ask).toHaveBeenCalledTimes(2);
    // Another vendor, or another revision, is another thing to send.
    void store().runLive({ vendor: "Slant 3D", consent: { key: "files:Slant 3D", ask } });
    await settle();
    take("live").resolve(packetAnswer("both"));
    await settle();
    await openModel(PROJECT_A, 2);
    void quote("files:OSH Cut");
    await settle();
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("names the one estimating shop in a whole-order check, even after an upload was agreed", async () => {
    await openModel(PROJECT_A, 1);
    useInkProcurementStore.setState({ liveAgreed: true });
    const ask = vi.fn(async () => true);
    void store().runLive({ estimateVendor: "SSG MFG", consent: { key: "prices+estimates", ask } });
    await settle();
    const request = take("live");
    expect(request.body).toEqual({
      live: true,
      liveVendor: "SSG MFG",
      liveCatalog: true,
      refresh: true,
    });
    request.resolve(packetAnswer("estimated"));
    await settle();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(planStateOf(store().plan)?.mode).toBe("prices");
  });

  describe("a partial live answer", () => {
    const partial = (freshness: string, preflight: Record<string, unknown>) =>
      ok({
        planId: "partial",
        passed: false,
        packet: {
          summary: {},
          assembly_name: "partial",
          live_network_used: true,
          handoffs: [
            {
              rung: 4,
              vendor: "DigiKey",
              adapter: "digikey_api",
              preflight,
              pricing: { freshness, priced_items: 1, unpriced_items: 0 },
              handoff: { kind: "open_links", links: [], instructions: "" },
              items: [],
              safety: {
                order_placed: false,
                payment_submitted: false,
                human_approval_required: true,
              },
            },
          ],
        },
      });
    const down = { status: "warn", warnings: ["Supplier unavailable (HTTP 503)."] };

    it("keeps the shops that answered a whole-order check, and says some did not", async () => {
      await openModel(PROJECT_A, 1);
      void store().runLive();
      take("live").resolve(partial("observed_catalog", down));
      await settle();
      expect(planName()).toBe("partial");
      expect(planStateOf(store().plan)).toMatchObject({ mode: "prices", problems: true });
      expect(store().live).toEqual({ status: "idle" });
      void store().runLive();
      take("live").resolve(packetAnswer("all answered"));
      await settle();
      expect(planStateOf(store().plan)?.problems).toBeUndefined();
    });

    it("keeps the order on screen when the one shop asked gives only an error", async () => {
      await openModel(PROJECT_A, 1);
      void store().runLive({ vendor: "DigiKey" });
      take("live").resolve(partial("observed_catalog", down));
      await settle();
      expect(planName()).toBe("alpha r1");
      expect(store().live).toEqual({
        status: "failed",
        vendor: "DigiKey",
        error: "Supplier unavailable (HTTP 503).",
      });
    });

    it.each([
      ["prices some lines", "live_store_price", down],
      ["refuses the design", "quote_required", { status: "fail", errors: ["Too thin"] }],
    ])("shows the answer when the shop asked %s", async (_, freshness, preflight) => {
      await openModel(PROJECT_A, 1);
      void store().runLive({ vendor: "DigiKey" });
      take("live").resolve(partial(freshness, preflight));
      await settle();
      expect(planName()).toBe("partial");
      expect(store().live).toEqual({ status: "idle" });
    });
  });

  it("keeps the order and its save when no supplier could be asked", async () => {
    await openModel(PROJECT_A, 1);
    for (const code of ["signed-out", "unauthorized", "offline", "not-configured"]) {
      void store().runLive();
      take("live").resolve({ ok: false, status: 401, body: { error: "No", code } });
      await settle();
      expect(store().live).toEqual({ status: "failed", error: "No", vendor: null, refusal: code });
      expect(planName()).toBe("alpha r1");
      void store().exportPacket();
      take("export").resolve(ok({ available: true, relativeDir: "orders/a", dir: "/a" }));
      await settle();
      expect(store().exported.status).toBe("saved");
    }
  });

  it("shares one refresh between overlapping focus events", async () => {
    await openModel(PROJECT_A, 1);
    const first = store().refreshShop();
    const second = store().refreshShop();
    expect(second).toBe(first);
    expect(pending("/api/ink/bom")).toHaveLength(1);
    expect(pending("/api/ink/shop-profile")).toHaveLength(1);
  });

  it("keeps the order on screen through overlapping reloads", async () => {
    await openModel(PROJECT_A, 1);
    void store().loadBom();
    void store().loadBom();
    void store().loadPlan();
    void store().loadPlan();
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r1");
    expect(planName()).toBe("alpha r1");
  });

  it("shows a live check that lands before the catalog plan has loaded", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    void store().runLive({ vendor: "McMaster-Carr" });
    take("live", "alpha").resolve(packetAnswer("alpha live"));
    await settle();

    expect(planName()).toBe("alpha live");
    expect(store().live).toEqual({ status: "idle" });
  });

  it("does not plan after a BOM retry that outlived its project", async () => {
    store().setTarget(PROJECT_A);
    store().setRevision(1);
    take("bom", "alpha").reject(new Error("engine busy"));
    await settle();
    take("plan", "alpha").resolve(packetAnswer("alpha r1"));
    await settle();
    expect(store().bom.status).toBe("error");

    void store().retryLoad();
    store().setTarget(PROJECT_B);
    take("bom", "alpha").resolve(bomAnswer("alpha r1"));
    await settle();

    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    expect(store().bom).toEqual({ status: "idle" });
  });
});

describe("useInkProcurementStore across Ink accounts", () => {
  const yes = () => vi.fn(async () => true);
  const failure: InkJsonAnswer = { ok: false, status: 502, body: { error: "Supplier timed out" } };

  it.each([
    ["signs out", null],
    ["switches to another account", "B"],
  ])("forgets every consent, but not the local order, when A %s", async (_, next) => {
    account.signInAs("A");
    await openModel(PROJECT_A, 1);
    void store().runLive({ confirmUpload: yes() });
    await settle();
    take("live").resolve(failure);
    await settle();
    void store().runLive({ vendor: "OSH Cut", consent: { key: "files:OSH Cut", ask: yes() } });
    await settle();
    take("live").resolve(failure);
    await settle();
    expect(store()).toMatchObject({ liveAgreed: true, sendsAgreed: ["files:OSH Cut"] });
    // A token refresh is not another account.
    account.signInAs("A");
    expect(store().liveAgreed).toBe(true);

    account.signInAs(next);
    expect(store()).toMatchObject({
      liveAgreed: false,
      sendsAgreed: [],
      live: { status: "idle" },
    });
    expect(planName()).toBe("alpha r1");
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r1");
    expect(requests).toHaveLength(0);

    const no = vi.fn(async () => false);
    await store().runLive({ confirmUpload: no });
    await store().runLive({ vendor: "OSH Cut", consent: { key: "files:OSH Cut", ask: no } });
    expect(no).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(0);
  });

  it("never lets A's open prompt agree for B, or block B's own", async () => {
    account.signInAs("A");
    await openModel(PROJECT_A, 1);
    const answers: Array<(agreed: boolean) => void> = [];
    const ask = vi.fn(() => new Promise<boolean>((resolve) => answers.push(resolve)));
    void store().runLive({ confirmUpload: ask });
    account.signInAs("B");
    void store().runLive({ confirmUpload: ask });
    expect(ask).toHaveBeenCalledTimes(2);

    answers[0]!(true);
    await settle();
    expect(store()).toMatchObject({ liveAgreed: false, live: { status: "idle" } });
    expect(requests).toHaveLength(0);
    // A's late answer leaves B's prompt the only one.
    void store().runLive({ confirmUpload: ask });
    expect(ask).toHaveBeenCalledTimes(2);

    answers[1]!(true);
    await settle();
    expect(pending("/api/ink/buy/plan")).toHaveLength(1);
  });

  it("sends nothing when the account changes while its token is being read", async () => {
    account.signInAs("A");
    await openModel(PROJECT_A, 1);
    let token = (_: Record<string, string>) => {};
    account.headers = () => new Promise((resolve) => (token = resolve));
    void store().runLive({ confirmUpload: yes() });
    await settle();
    account.signInAs("B");
    token({});
    await settle();
    expect(requests).toHaveLength(0);
    expect(store()).toMatchObject({ liveAgreed: false, live: { status: "idle" } });
  });

  it("ignores A's late quote while the local order still saves, reloads and shows signed out", async () => {
    account.signInAs("A");
    await openModel(PROJECT_A, 1);
    void store().runLive({ vendor: "OSH Cut" });
    await settle();
    void store().exportPacket("vendor-files");
    account.signInAs(null);
    take("live").resolve(packetAnswer("A's private cart"));
    take("export").resolve(ok({ available: true, relativeDir: "orders/a", dir: "/a" }));
    await settle();
    expect(planName()).toBe("alpha r1");
    expect(store()).toMatchObject({ live: { status: "idle" }, exported: { status: "saved" } });

    void store().refreshShop();
    take("shop").resolve(shopAnswer("New stock"));
    take("bom").resolve(bomAnswer("new stock"));
    await settle();
    take("plan").resolve(packetAnswer("new stock"));
    await settle();
    expect(planName()).toBe("new stock");
  });

  it("asks again after signing in, and keeps the retry", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive({ confirmUpload: yes() });
    await settle();
    take("live").resolve({ ok: false, status: 401, body: { error: "No", code: "signed-out" } });
    await settle();
    account.signInAs("B");
    expect(store()).toMatchObject({ liveAgreed: false, live: { refusal: "signed-out" } });
    const no = vi.fn(async () => false);
    await store().runLive({ confirmUpload: no });
    expect(no).toHaveBeenCalledTimes(1);
  });
});

describe("useInkProcurementStore without a revision", () => {
  it("drops the last revision's order and fetches nothing while the revision is cleared", async () => {
    await openModel(PROJECT_A, 1);
    void store().exportPacket();
    void store().runLive();
    store().setRevision(null);

    expect(store()).toMatchObject({
      revision: null,
      bom: { status: "idle" },
      plan: { status: "idle" },
      live: { status: "idle" },
      exported: { status: "idle" },
    });
    take("live", "alpha").resolve(packetAnswer("alpha live"));
    take("export", "alpha").resolve(ok({ available: true, relativeDir: "orders/a", dir: "/a" }));
    await settle();
    expect(requests).toHaveLength(0);
    expect(store().plan).toEqual({ status: "idle" });
    expect(store().exported).toEqual({ status: "idle" });

    store().setRevision(2);
    expect(pending("/api/ink/bom")).toHaveLength(1);
  });
});

describe("useInkProcurementStore across edits to the open model", () => {
  const SHOWN = {
    project: "/work/alpha",
    instanceId: "engine-a",
    fileAbs: "/work/alpha/shade.ink",
    target: "root",
    bundleRevision: 7,
    sourceFingerprint: "abc",
    build: { state: "ok" },
  } as never as Record<string, unknown>;
  const show = (patch: Record<string, unknown>) =>
    useInkViewerStore.setState({ engineState: { ...SHOWN, ...patch } as never });

  it("keeps the last parts list, as loading, while an edit rebuilds, then swaps in the new one", async () => {
    show({});
    await openModel(PROJECT_A, 7);
    void store().runLive();

    // The agent saves: the engine rebuilds the same model under a new revision.
    show({ bundleRevision: 8, sourceFingerprint: "def", build: { state: "building" } });
    expect(store().revision).toBeNull();
    expect(store().bom.status).toBe("loading");
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r7");
    // Prices and vendor actions still retire with the revision.
    expect(store()).toMatchObject({ plan: { status: "idle" }, live: { status: "idle" } });
    take("live", "alpha").resolve(packetAnswer("alpha live r7"));
    await settle();
    expect(store().live).toEqual({ status: "idle" });

    // The sync clears the revision while the build runs; the kept list stays.
    store().setRevision(null);
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r7");

    show({ bundleRevision: 8, sourceFingerprint: "def", build: { state: "ok" } });
    store().setRevision(8);
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r7");
    take("bom", "alpha").resolve(bomAnswer("alpha r8"));
    await settle();
    expect(store().bom.status).toBe("ready");
    expect(bomReportOf(store().bom)?.assembly_name).toBe("alpha r8");
  });

  it("does not fetch BOM or plan during a rebuild that kept a waiting part key without a prior BOM", async () => {
    show({});
    store().setTarget(PROJECT_A);
    store().setPartKey("root/Base");
    show({ bundleRevision: 8, sourceFingerprint: "def", build: { state: "building" } });
    expect(store()).toMatchObject({
      revision: null,
      partKey: "root/Base",
      partsOutdated: false,
      bom: { status: "loading", previous: null },
    });
    const refresh = store().refreshShop();
    expect(pending("/api/ink/shop-profile")).toHaveLength(1);
    expect(pending("/api/ink/bom")).toHaveLength(0);
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
    take("shop", "alpha").resolve(shopAnswer("alpha shop"));
    await refresh;
    expect(pending("/api/ink/bom")).toHaveLength(0);
    expect(pending("/api/ink/buy/plan")).toHaveLength(0);
  });

  it("drops the parts list for a failed build, another model, or another project", async () => {
    for (const next of [
      { bundleRevision: 8, build: { state: "failed", message: "x" } },
      { bundleRevision: 8, fileAbs: "/work/alpha/arm.ink" },
      { bundleRevision: 8, target: "root/arm" },
      { bundleRevision: 8, instanceId: "engine-b" },
      { project: "/work/beta", fileAbs: "/work/beta/shade.ink" },
    ]) {
      show({});
      await openModel(PROJECT_A, 7);
      show(next);
      expect(store().bom).toEqual({ status: "idle" });
      useInkViewerStore.setState({ engineState: null });
      requests.length = 0;
      store().setTarget(null);
    }
  });

  it("drops the kept parts list when the rebuild fails", async () => {
    show({});
    await openModel(PROJECT_A, 7);
    show({ bundleRevision: 8, build: { state: "building" } });
    expect(store().bom.status).toBe("loading");
    show({ bundleRevision: 8, build: { state: "failed", message: "x" } });
    expect(store().bom).toEqual({ status: "idle" });
  });

  it("drops the parts list when the stage starts opening another model", async () => {
    show({});
    await openModel(PROJECT_A, 7);
    useInkViewerStore.setState({ openingModelPath: "/work/alpha/arm.ink" });
    expect(store().bom).toEqual({ status: "idle" });
    useInkViewerStore.setState({ openingModelPath: null });
  });
});

describe("useInkProcurementStore order status", () => {
  it("prevents a save from clearing stale prices", async () => {
    await openModel(PROJECT_A, 1);
    void store().runLive();
    take("live", "alpha").reject(new Error("vendor timeout"));
    await settle();
    expect(store().live.status).toBe("failed");

    void store().exportPacket();
    expect(store().live.status).toBe("failed");
    expect(pending("/api/ink/buy/export")).toHaveLength(0);
    void store().exportPacket("vendor-files");
    const download = take("export");
    expect(download.body?.planId).toBe("alpha r1");
    download.reject(new Error("disk full"));
    await settle();
    expect(store().exported).toMatchObject({ status: "error", purpose: "vendor-files" });
    expect(store().live.status).toBe("failed");
    void store().runLive();
    expect(store().exported).toEqual({ status: "idle" });
  });
});

it("opens the order before catalog evidence arrives and ignores late grades after an edit", async () => {
  store().setTarget(PROJECT_A);
  store().setRevision(1);
  take("bom").resolve(
    ok({ trustToken: "first", report: { assembly_name: "First", buy_by_vendor: [] } }),
  );
  await settle();
  expect(bomReportOf(store().bom)?.assembly_name).toBe("First");
  const lookup = take("bom");
  expect(lookup.url).toContain("&trust=first");
  take("plan").resolve(packetAnswer("First"));
  store().setRevision(2);
  take("bom").resolve(bomAnswer("Second"));
  await settle();
  lookup.resolve(bomAnswer("First with grades"));
  await settle();
  expect(bomReportOf(store().bom)?.assembly_name).toBe("Second");
});
