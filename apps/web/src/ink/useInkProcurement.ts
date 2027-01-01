import { secondTick } from "@t3tools/client-runtime/clock";
import { useEffect } from "react";
import { msg } from "gt-react";
import { inkAccount } from "../cloud/inkAccount";
import { m } from "../i18n/messages";
import { create } from "zustand";

import {
  formatInkError,
  getInkCloudHeadersForHost,
  inkAnswerError,
  inkApiTarget,
  inkJsonRequest,
  sameInkApiTarget,
  type InkApiTarget,
  type InkJsonAnswer,
} from "./inkApi";
import { isInkBuildReady } from "./inkEvidence.logic";
import {
  decodeBomReport,
  decodeOrderPacket,
  decodeShopSummary,
  type ShopSummary,
} from "./inkProcurement.decode";
import { answeredLive, needsCredentials } from "./inkProcurement.quote";
import type {
  BomReport,
  ExportResponse,
  OrderPacket,
  ProcurementUnavailable,
} from "./inkProcurement.types";
import { isSameOpenModel, useInkViewerStore } from "./viewer/viewerStore";

type Load<T> =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly previous: T | null; readonly startedAt?: number }
  | { readonly status: "ready"; readonly value: T }
  | { readonly status: "unavailable"; readonly unavailable: ProcurementUnavailable }
  | { readonly status: "error"; readonly error: string };

export interface PlanState {
  readonly planId?: string;
  readonly packet: OrderPacket;
  /**
   * `catalog`: planned on this machine; no supplier was contacted.
   * `prices` and `quotes`: the whole order was checked live, with or without part uploads.
   * `vendor`: one or more vendors were asked live on their own; the rest are catalog prices.
   */
  readonly mode: "catalog" | "prices" | "quotes" | "vendor";
  /** A whole-order check came back with a supplier error or a failed check; each shop says which. */
  readonly problems?: true;
}

/**
 * One live check runs at a time. `vendor` names the one vendor it asks, so only that vendor's
 * section spins or shows the failure while every other section stays usable; null is the whole
 * order, which the order bar reports.
 */
export type LiveState =
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly vendor: string | null }
  | {
      readonly status: "failed";
      readonly error: string;
      readonly vendor: string | null;
      /** Why no supplier was asked. The order on screen is as good as before, so it can be saved. */
      readonly refusal?: LiveRefusal;
    };

const LIVE_REFUSALS = [
  /** This client has no Ink account and the host has no key of its own. */
  "signed-out",
  /** Ink Cloud turned the account away. */
  "unauthorized",
  /** The host runs with `INK_OFFLINE`. */
  "offline",
  /** Ink Cloud is off on the host, or an operator manages it. */
  "not-configured",
  /** The request never left this client. */
  "not-sent",
] as const;
type LiveRefusal = (typeof LIVE_REFUSALS)[number];

const refusalOf = (answer: InkJsonAnswer) =>
  LIVE_REFUSALS.find((refusal) => !answer.ok && refusal === answer.body?.code);

/** A failed whole-order check leaves every price behind, unless no supplier was asked. */
export const livePricesStale = (live: LiveState) =>
  live.status === "failed" && live.vendor === null && !live.refusal;

type ExportPurpose = "vendor-files" | "order";

export type ExportState =
  | { readonly status: "idle" }
  | { readonly status: "saving" }
  | {
      readonly status: "saved";
      readonly omissions?: readonly string[];
      readonly relativeDir: string;
      readonly dir: string;
    }
  | { readonly status: "error"; readonly error: string; readonly purpose?: ExportPurpose };

/** The Parts surface's layouts: one section per vendor, or one table of every part. */
export type InkOrderLayout = "vendor" | "sheet";

interface InkProcurementStore {
  readonly target: InkApiTarget | null;
  readonly revision: number | null;
  readonly bom: Load<BomReport>;
  /**
   * The parts in `bom` are an earlier revision's, kept in view until the next ones land, or no
   * longer the files on disk. They can be read, never copied, bought or joined to a newer order.
   */
  readonly partsOutdated: boolean;
  readonly plan: Load<PlanState>;
  readonly live: LiveState;
  readonly exported: ExportState;
  /** Null until loaded, or when the server has no Shop Profile route. */
  readonly shop: ShopSummary | null;
  /** Remembered for the session, so the Parts surface reopens the way it was left. */
  readonly layout: InkOrderLayout;
  /** The part the Parts surface shows on its own, or null for the whole order. */
  readonly partKey: string | null;
  /** Survives panel switches within the open model. */
  readonly search: { scope: string; text: string; fromModel: boolean } | null;
  readonly setSearch: (search: InkProcurementStore["search"]) => void;
  /** The buyer agreed to send this model revision to outside shops for quotes. */
  readonly liveAgreed: boolean;
  /** Smaller sends the buyer agreed to for this model revision, by `LiveConsent.key`. */
  readonly sendsAgreed: readonly string[];
  readonly setLayout: (layout: InkOrderLayout) => void;
  readonly setPartKey: (key: string | null) => void;
  readonly setTarget: (target: InkApiTarget | null) => void;
  /** The panel can mount before its model is ready and stay open through edits. */
  readonly partsPanels: number;
  readonly watchParts: () => () => void;
  /** Retry missing order data on reopening Parts. */
  readonly warm: () => void;
  readonly setRevision: (revision: number | null) => void;
  /**
   * The open model's revision is gone. Prices and vendor actions retire with it. An edit to the same
   * model (`keepParts`) keeps its last parts list on screen, as loading, until the next BOM lands,
   * so the Parts row and panel do not collapse and regrow on every save.
   */
  readonly retireRevision: (options: { readonly keepParts: boolean }) => void;
  readonly loadBom: () => Promise<void>;
  readonly loadShop: (reason?: "revision" | "refresh") => Promise<void>;
  /** Re-reads the Shop Profile and the order it shapes (on-hand stock, in-house capabilities). */
  readonly refreshShop: () => Promise<void>;
  /**
   * Consent, live checks, prices and private carts belong to the account that asked. Drops them all
   * when the account changes, and plans the order again only if it held live prices.
   */
  readonly dropLivePrices: () => void;
  /** Retries whatever failed to load (the BOM, then the plan) for the model still open. */
  readonly retryLoad: () => Promise<void>;
  readonly loadPlan: (options?: { readonly refresh?: boolean }) => Promise<void>;
  /**
   * With `vendor`, asks only that vendor live (a quote and a draft cart) and keeps other vendors'
   * earlier live quotes. Without it, prices the whole order live. `confirmUpload` asks before that
   * uploads part files; `consent` asks before anything smaller is sent. `estimateVendor` adds that
   * one shop's estimate to a whole-order check without uploads.
   */
  readonly runLive: (options?: {
    readonly vendor?: string;
    readonly confirmUpload?: () => Promise<boolean>;
    readonly consent?: LiveConsent;
    readonly estimateVendor?: string;
    readonly refresh?: boolean;
  }) => Promise<void>;
  readonly exportPacket: (purpose?: ExportPurpose) => Promise<void>;
}

/** One thing a live check would send, asked about once per model revision. */
export interface LiveConsent {
  readonly key: string;
  readonly ask: () => Promise<boolean>;
}

function unavailableOf(answer: InkJsonAnswer): ProcurementUnavailable | null {
  return answer.ok && answer.body?.available === false
    ? (answer.body as unknown as ProcurementUnavailable)
    : null;
}

/** A model revision's order state before anything has loaded for it. */
const FRESH_ORDER = {
  liveAgreed: false,
  sendsAgreed: [],
  plan: { status: "idle" },
  live: { status: "idle" },
  exported: { status: "idle" },
} as const;

// Latest-wins tokens per request kind, so an older fetch of the same kind never lands.
let bomSeq = 0;
let planSeq = 0;
let shopSeq = 0;
let shopIdentity: string | undefined;
/** Bumped whenever the project or model revision changes; work from an older scope is dropped. */
let orderScope = 0;
/** Bumped whenever the Ink account changes; its consent and live checks are dropped. */
let accountScope = 0;
/** Counts each time the parts became outdated, so one already being fetched cannot clear that. */
let outdatedMark = 0;

/** The refresh in flight for this scope; a second call while it runs queues one follow-up pass. */
let refreshing: { readonly scope: number; readonly work: Promise<void>; pending: boolean } | null =
  null;

/**
 * The model on screen, as the engine named it. A live check sends part files out, and the server
 * may already show a newer model than this client has heard of, so the server checks these first.
 */
function shownModel(): Record<string, unknown> {
  const state = useInkViewerStore.getState().engineState;
  return {
    ...(state?.fileAbs ? { expectedFileAbs: state.fileAbs } : {}),
    ...(typeof state?.bundleRevision === "number"
      ? { expectedRevision: state.bundleRevision }
      : {}),
    ...(state?.instanceId ? { expectedInstanceId: state.instanceId } : {}),
    ...(state?.sourceFingerprint ? { expectedSourceFingerprint: state.sourceFingerprint } : {}),
  };
}

export const useInkProcurementStore = create<InkProcurementStore>((set, get) => {
  /** Whether the consent prompt on screen still belongs to this order and account. */
  let confirming: (() => boolean) | null = null;
  let initialProfile: Promise<void> | null = null;
  // A model conflict can beat the viewer update. Retire the entire packet, including private
  // cart links, and prevent a concurrent catalog read or save from restoring it.
  const retirePlan = (answer: InkJsonAnswer) => {
    if (answer.status !== 409 || answer.body?.stalePlan !== true) return false;
    orderScope++;
    planSeq++;
    outdatedMark++;
    set({
      ...FRESH_ORDER,
      partsOutdated: bomReportOf(get().bom) !== null,
      plan: { status: "error", error: inkAnswerError(answer) },
    });
    return true;
  };
  /** Drops the order on screen, and any request for it, so the next load plans it again. */
  const retireOrder = () => {
    const { plan, live, liveAgreed } = get();
    if (plan.status === "idle" && live.status === "idle" && !liveAgreed) return;
    orderScope++;
    planSeq++;
    set(FRESH_ORDER);
  };
  /**
   * No model revision to order from: drops any in-flight or shown parts and fetches nothing, since
   * the engine may still answer for the model being left.
   */
  const dropOrder = (keepSearch = false) => {
    bomSeq += 1;
    planSeq += 1;
    orderScope += 1;
    set({
      revision: null,
      partKey: null,
      search: keepSearch ? get().search : null,
      bom: { status: "idle" },
      partsOutdated: false,
      ...FRESH_ORDER,
    });
  };
  // A focus refresh or a bench edit can supersede a pending list without
  // changing the model revision. Only the newest list may start a plan.
  const loadPartsAndPlan = async () => {
    const scope = orderScope;
    const list = get().loadBom();
    const seq = bomSeq;
    await list;
    if (scope === orderScope && seq === bomSeq) await get().loadPlan();
  };
  const warm = () => {
    const { bom, partsOutdated, plan, revision } = get();
    if (revision === null || bom.status === "loading") return;
    // A recovered order can omit parts. On reopen fill in just the missing
    // list, unless the profile check already replaced it or the model changed.
    if (bom.status === "error" && plan.status === "ready") {
      void get()
        .loadShop()
        .then(() => {
          if (get().bom === bom && get().plan === plan) void get().loadBom();
        });
      return;
    }
    if (
      (bom.status === "error" && (plan.status === "error" || plan.status === "unavailable")) ||
      (partsOutdated && bom.status === "ready")
    ) {
      void get().refreshShop();
      return;
    }
    void get().loadShop();
    if (bom.status === "ready" && (plan.status === "idle" || plan.status === "error")) {
      void get().loadPlan();
    }
  };
  return {
    target: null,
    revision: null,
    bom: { status: "idle" },
    partsOutdated: false,
    ...FRESH_ORDER,
    shop: null,
    layout: "vendor",
    partKey: null,
    search: null,
    setSearch: (search) => set({ search }),

    setLayout: (layout) => set({ layout }),
    setPartKey: (partKey) => set({ partKey }),
    setTarget: (target) => {
      if (sameInkApiTarget(get().target, target)) return;
      bomSeq += 1;
      planSeq += 1;
      shopSeq += 1;
      shopIdentity = undefined;
      orderScope += 1;
      set({
        target,
        revision: null,
        bom: { status: "idle" },
        partsOutdated: false,
        ...FRESH_ORDER,
        shop: null,
        partKey: null,
        search: null,
      });
    },
    partsPanels: 0,
    watchParts: () => {
      set((s) => ({ partsPanels: s.partsPanels + 1 }));
      warm();
      return () =>
        set((s) => ({
          partsPanels: s.partsPanels - 1,
          // An empty preview field only needs to stay mounted while it can have focus.
          search: s.partsPanels === 1 && !s.search?.text ? null : s.search,
        }));
    },
    warm,

    retireRevision: ({ keepParts }) => {
      const current = get();
      const previous = keepParts ? bomReportOf(current.bom) : null;
      if (!previous && !(keepParts && current.partKey !== null)) return dropOrder(keepParts);
      bomSeq += 1;
      planSeq += 1;
      orderScope += 1;
      outdatedMark += 1;
      set({
        revision: null,
        bom: { status: "loading", previous },
        partsOutdated: previous !== null,
        ...FRESH_ORDER,
      });
    },

    setRevision: (revision) => {
      const current = get();
      if (revision === null) {
        // A retired revision's parts list stays until the next revision answers; nothing loads it.
        const retained = current.revision === null && current.bom.status === "loading";
        if (
          current.revision === null &&
          (current.partKey === null || retained) &&
          (current.bom.status === "idle" || retained) &&
          current.plan.status === "idle" &&
          current.live.status === "idle" &&
          !current.liveAgreed &&
          current.exported.status === "idle"
        ) {
          return;
        }
        return dropOrder();
      }
      if (current.revision === revision) return;
      planSeq += 1;
      orderScope += 1;
      outdatedMark += 1;
      set({ revision, partsOutdated: bomReportOf(current.bom) !== null, ...FRESH_ORDER });
      // Let the catalog plan reuse the finished list, even when Parts mounts mid-load.
      const profile = get().loadShop("revision");
      initialProfile = profile;
      void profile.then(() => {
        if (initialProfile === profile) initialProfile = null;
      });
      void loadPartsAndPlan();
    },

    loadBom: async () => {
      const seq = ++bomSeq;
      const mark = outdatedMark;
      set({
        bom: {
          status: "loading",
          previous: bomReportOf(get().bom),
          startedAt: secondTick.getSnapshot(),
        },
      });
      try {
        const answer = await inkJsonRequest(
          "/api/ink/bom?bench=1&volume=1",
          undefined,
          get().target,
          // Allow the server its five minutes for a cold list plus connection time.
          { timeoutMs: 5 * 60_000 + 30_000 },
        );
        if (seq !== bomSeq) return;
        const unavailable = unavailableOf(answer);
        if (unavailable)
          return set({ bom: { status: "unavailable", unavailable }, partsOutdated: false });
        const report = answer.ok ? decodeBomReport(answer.body?.report) : null;
        set({
          bom: report
            ? { status: "ready", value: report }
            : { status: "error", error: inkAnswerError(answer) },
          partsOutdated: report !== null && mark !== outdatedMark,
        });
        const token = answer.body?.trustToken;
        if (report && typeof token === "string" && seq === bomSeq) {
          // The order plan starts as soon as the BOM arrives, even while catalog models load.
          void inkJsonRequest(
            `/api/ink/bom?bench=1&volume=1&trust=${encodeURIComponent(token)}`,
            undefined,
            get().target,
            { timeoutMs: 90_000 },
          )
            .then((graded) => {
              if (seq !== bomSeq || !graded.ok) return;
              const enriched = decodeBomReport(graded.body?.report);
              if (enriched) set({ bom: { status: "ready", value: enriched } });
            })
            .catch(() => {
              // Optional evidence never invalidates the loaded BOM.
            });
        }
      } catch (error) {
        if (seq === bomSeq)
          set({ bom: { status: "error", error: formatInkError(error) }, partsOutdated: false });
      }
    },

    loadShop: async (reason) => {
      // While both requests are pending, let the first profile establish the
      // baseline before checking again. A ready list needs a check immediately.
      if (!reason && initialProfile && get().bom.status === "loading") {
        const pending = shopSeq;
        await initialProfile;
        if (pending !== shopSeq || get().revision === null) return;
      }
      const seq = ++shopSeq;
      const previous = shopIdentity;
      // A new list may use different stock. Until its profile answers a
      // focus check cannot rely on the last revision's baseline.
      if (reason === "revision") shopIdentity = undefined;
      const { target, bom: listAtStart } = get();
      const projectId = target?.projectId?.trim();
      try {
        const answer = await inkJsonRequest(
          projectId
            ? `/api/ink/shop-profile?projectId=${encodeURIComponent(projectId)}`
            : "/api/ink/shop-profile",
          undefined,
          target,
          { timeoutMs: 30_000 },
        );
        // Older servers lack the route; the order then keeps the vendors `ink buy` chose.
        if (seq === shopSeq && answer.ok) {
          const next = JSON.stringify(answer.body);
          const changed = previous === undefined ? reason !== "revision" : previous !== next;
          shopIdentity = next;
          if (changed) {
            const { bom, revision } = get();
            const scope = orderScope;
            retireOrder();
            // A pending list that predates this check can have the old stock.
            // Keep a newer list unless retiring its order also stopped its plan.
            const interrupted =
              bom.status === "loading" && (bom === listAtStart || scope !== orderScope);
            if (
              reason !== "refresh" &&
              revision !== null &&
              (bom.status === "ready" || bom.status === "error" || interrupted)
            ) {
              set({ partsOutdated: bomReportOf(bom) !== null });
              void loadPartsAndPlan();
            }
          }
          set({ shop: decodeShopSummary(answer.body) });
        }
      } catch {
        if (seq === shopSeq) set({ shop: null });
      }
    },

    dropLivePrices: () => {
      const { plan, live, revision } = get();
      accountScope++;
      set({
        liveAgreed: false,
        sendsAgreed: [],
        // Signing in answers this refusal, so its retry stays.
        live: live.status === "failed" && live.refusal === "signed-out" ? live : { status: "idle" },
      });
      const shown = planStateOf(plan);
      // A catalog plan was made on this machine and needs no account.
      if (!shown || shown.mode === "catalog") return;
      retireOrder();
      if (revision !== null) void get().loadPlan();
    },

    refreshShop: () => {
      const { revision, target } = get();
      const scope = orderScope;
      if (refreshing?.scope === scope) {
        // A save right after an earlier refresh started must still re-read the updated profile.
        refreshing.pending = true;
        return refreshing.work;
      }
      const entry = { scope, work: Promise.resolve(), pending: false };
      const run = async () => {
        do {
          entry.pending = false;
          const shop = get().loadShop("refresh");
          // Parts kept from a retired revision wait for the next one, whatever the shop says.
          if (
            get().bom.status === "idle" ||
            (get().revision === null && (get().partsOutdated || get().bom.status === "loading"))
          ) {
            await shop;
          } else {
            const list = get().loadBom();
            const seq = bomSeq;
            await Promise.all([shop, list]);
            if (
              seq === bomSeq &&
              (scope === orderScope ||
                (get().plan.status === "idle" &&
                  get().revision === revision &&
                  get().target === target))
            )
              await get().loadPlan();
          }
        } while (entry.pending && scope === orderScope);
      };
      const work = run().finally(() => {
        if (refreshing === entry) refreshing = null;
      });
      entry.work = work;
      refreshing = entry;
      return work;
    },

    retryLoad: async () => {
      const { bom, plan, partsOutdated, revision } = get();
      if (bom.status === "loading") return;
      if (bom.status === "error" || bom.status === "unavailable") {
        return planStateOf(plan) ? get().loadBom() : loadPartsAndPlan();
      }
      if (partsOutdated && revision !== null) return loadPartsAndPlan();
      await get().loadPlan();
    },

    loadPlan: async (options = {}) => {
      const previous = planStateOf(get().plan);
      // Live prices are newer than any catalog plan for this revision; keep them.
      if (previous && previous.mode !== "catalog") return;
      const seq = ++planSeq;
      set({ plan: { status: "loading", previous, startedAt: secondTick.getSnapshot() } });
      try {
        const answer = await inkJsonRequest(
          "/api/ink/buy/plan",
          {
            live: false,
            refresh: options.refresh === true,
          },
          get().target,
          { timeoutMs: 150_000 },
        );
        if (seq !== planSeq || retirePlan(answer)) return;
        const unavailable = unavailableOf(answer);
        if (unavailable) return set({ plan: { status: "unavailable", unavailable } });
        const packet = answer.ok ? decodeOrderPacket(answer.body?.packet) : null;
        set({
          plan: packet
            ? {
                status: "ready",
                value: {
                  ...(typeof answer.body?.planId === "string"
                    ? { planId: answer.body.planId }
                    : {}),
                  packet,
                  mode: "catalog",
                },
              }
            : { status: "error", error: inkAnswerError(answer) },
        });
      } catch (error) {
        if (seq === planSeq) set({ plan: { status: "error", error: formatInkError(error) } });
      }
    },

    runLive: async (options = {}) => {
      if (get().live.status === "running" || confirming?.()) return;
      const vendor = options.vendor ?? null;
      const scope = orderScope;
      const account = accountScope;
      const isCurrent = () => scope === orderScope && account === accountScope;
      // Read before asking: the buyer agrees to send the model they are looking at.
      const model = shownModel();
      const uploads = !vendor && options.confirmUpload !== undefined;
      const { consent } = options;
      const ask = uploads
        ? get().liveAgreed
          ? null
          : options.confirmUpload
        : consent && !get().sendsAgreed.includes(consent.key)
          ? consent.ask
          : null;
      if (ask) {
        confirming = isCurrent;
        try {
          if (!(await ask()) || !isCurrent()) return;
        } finally {
          if (confirming === isCurrent) confirming = null;
        }
        if (uploads) set({ liveAgreed: true });
        else if (consent) set({ sendsAgreed: [...get().sendsAgreed, consent.key] });
      }
      const { exported, liveAgreed } = get();
      const shown = planStateOf(get().plan);
      // A live check is the newest order status; an earlier save's outcome steps aside.
      const clearExport = exported.status !== "saving";
      set({
        live: { status: "running", vendor },
        ...(clearExport ? { exported: { status: "idle" } } : {}),
      });
      let sent = false;
      try {
        const { target } = get();
        const signedIn = inkAccount !== null && inkAccount.getState()._tag !== "SignedOut";
        const headers = signedIn ? await getInkCloudHeadersForHost(target) : {};
        // The buyer agreed to send the order that was on screen, not the one that replaced it,
        // and only as the account they were signed in to.
        if (!isCurrent()) return;
        sent = true;
        const answer = await inkJsonRequest(
          "/api/ink/buy/plan",
          // A vendor's own Get quote is the buyer's go-ahead for that vendor alone. A buy-only
          // order needed no upload prompt: keep it catalog-only even if a missing stock record
          // reclassifies a part while prices are loading.
          vendor
            ? {
                live: true,
                liveVendor: vendor,
                refresh: options.refresh === true,
                ...(shown?.planId ? { basePlanId: shown.planId } : {}),
                ...model,
              }
            : options.estimateVendor
              ? // Naming the shop keeps this from uploading files, even if a part is rerouted.
                {
                  live: true,
                  liveVendor: options.estimateVendor,
                  liveCatalog: true,
                  refresh: true,
                  ...model,
                }
              : liveAgreed
                ? { live: true, refresh: options.refresh === true, ...model }
                : { liveCatalog: true, refresh: true, ...model },
          target,
          { headers, timeoutMs: 360_000 },
        );
        // A newer project, revision or account already reset `live`, and may have its own run going.
        if (!isCurrent() || retirePlan(answer)) return;
        const clearCompletedExport =
          get().exported.status !== "saving" ? { exported: { status: "idle" } as const } : {};
        const packet = answer.ok ? decodeOrderPacket(answer.body?.packet) : null;
        if (!packet) {
          const unavailable = unavailableOf(answer);
          const error = unavailable ? unavailable.hint : inkAnswerError(answer);
          const refusal = refusalOf(answer);
          return set({
            live: { status: "failed", error, vendor, ...(refusal ? { refusal } : {}) },
            ...clearCompletedExport,
          });
        }
        // An `ink` that never used the account answers with the same catalog prices.
        if (
          [...packet.handoffs, ...(packet.custom_fabrication ?? [])].some(
            (handoff) => handoff.vendor === vendor && needsCredentials(handoff),
          )
        ) {
          const error = m(msg`${{ vendor: vendor ?? "" }} didn’t return live prices.`);
          return set({ live: { status: "failed", error, vendor }, ...clearCompletedExport });
        }
        // The shop asked gave an error and no price. Keep the order on screen, which may hold an
        // earlier quote. A design it refused is an answer, and shows in its section.
        if (vendor && answer.body?.passed === false) {
          const own = [...packet.handoffs, ...(packet.custom_fabrication ?? [])].filter(
            (handoff) => handoff.vendor === vendor,
          );
          if (!own.some(answeredLive)) {
            const error =
              own.flatMap((handoff) => handoff.preflight.warnings ?? [])[0] ??
              m(msg`${{ vendor }} didn’t return live prices.`);
            return set({ live: { status: "failed", error, vendor }, ...clearCompletedExport });
          }
        }
        // A manual price check supersedes background results. Only the upload-enabled
        // request can establish that fabrication shops have been asked for quotes. An `ink`
        // without single-vendor quotes asks every vendor, which is a whole-order check.
        const wholeOrder = !vendor || answer.body?.liveScope === "order";
        const mode: PlanState["mode"] = wholeOrder
          ? vendor || (liveAgreed && !options.estimateVendor)
            ? "quotes"
            : "prices"
          : shown?.mode === "quotes"
            ? "quotes"
            : "vendor";
        planSeq += 1;
        set({
          plan: {
            status: "ready",
            value: {
              ...(typeof answer.body?.planId === "string" ? { planId: answer.body.planId } : {}),
              packet,
              mode,
              ...(!vendor && answer.body?.passed === false ? { problems: true as const } : {}),
            },
          },
          live: { status: "idle" },
        });
      } catch (error) {
        if (isCurrent()) {
          const clearCompletedExport =
            get().exported.status !== "saving" ? { exported: { status: "idle" } as const } : {};
          set({
            live: {
              status: "failed",
              error: formatInkError(error),
              vendor,
              ...(sent ? {} : { refusal: "not-sent" as const }),
            },
            ...clearCompletedExport,
          });
        }
      }
    },

    exportPacket: async (purpose = "order") => {
      if (get().exported.status === "saving") return;
      const scope = orderScope;
      const planId = planStateOf(get().plan)?.planId;
      const live = get().live;
      // Vendor files use the same server-verified packet, even if a price lookup timed out.
      // Keep whole-order saves blocked until the buyer has refreshed stale prices.
      if (
        !planId ||
        (live.status === "running" && (purpose === "order" || live.vendor === null)) ||
        (purpose === "order" && livePricesStale(live))
      )
        return set({
          exported: {
            status: "error",
            purpose,
            error: m(msg("Refresh the order before saving this packet.")),
          },
        });
      set({ exported: { status: "saving" } });
      try {
        const answer = await inkJsonRequest(
          "/api/ink/buy/export",
          { planId, ...shownModel() },
          get().target,
          { timeoutMs: 360000 },
        );
        if (scope !== orderScope || retirePlan(answer)) return;
        const body = answer.body as Partial<ExportResponse> | null;
        if (answer.ok && body?.available === true && typeof body.relativeDir === "string") {
          if (body.downloads) {
            const { default: JSZip } = await import("jszip");
            const zip = new JSZip();
            for (const [name, data] of Object.entries(body.downloads))
              zip.file(name, data, { base64: true });
            const blob = await zip.generateAsync({ type: "blob" });
            const { downloadUrl } = await import("./inkBuyHelpers");
            if (scope !== orderScope) return;
            const url = URL.createObjectURL(blob);
            downloadUrl(url, "order-packet.zip");
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          }
          return set({
            exported: {
              status: "saved",
              ...(body.omissions?.length ? { omissions: body.omissions } : {}),
              relativeDir: body.relativeDir,
              dir: body.dir ?? "",
            },
          });
        }
        const unavailable = unavailableOf(answer);
        set({
          exported: {
            status: "error",
            purpose,
            error: unavailable?.hint ?? inkAnswerError(answer),
          },
        });
      } catch (error) {
        if (scope === orderScope) {
          set({ exported: { status: "error", purpose, error: formatInkError(error) } });
        }
      }
    },
  };
});

/** The report last shown, kept on screen while a refresh is in flight. */
export function bomReportOf(bom: Load<BomReport>): BomReport | null {
  if (bom.status === "ready") return bom.value;
  if (bom.status === "loading") return bom.previous;
  return null;
}

/** The order plan last shown, kept on screen while a background refresh runs. */
export function planStateOf(plan: Load<PlanState>): PlanState | null {
  if (plan.status === "ready") return plan.value;
  if (plan.status === "loading") return plan.previous;
  return null;
}

const REFETCH_DEBOUNCE_MS = 250;

/** How a model-scoped store follows the open model: its state, and what a focus refresh does. */
export interface InkRevisionSync {
  readonly read: () => {
    readonly revision: number | null;
    readonly setTarget: (target: InkApiTarget | null) => void;
    readonly setRevision: (revision: number | null) => void;
  };
  readonly refresh: () => void;
}

/**
 * Keeps a model-scoped store in step with the open model: scopes it to the target, debounces the
 * model's revision into it, and refreshes it on window focus once a revision is known.
 */
export function useInkRevisionSync(
  sync: InkRevisionSync,
  bundleRevision: number | null | undefined,
  target?: InkApiTarget | null,
  needsSync = true,
): void {
  const revision = typeof bundleRevision === "number" ? bundleRevision : null;
  const environmentId = target?.environmentId ?? null;
  const projectId = target?.projectId ?? null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scopes requests and clears stale data whenever the active environment or project changes.
  useEffect(() => {
    sync.read().setTarget(inkApiTarget(environmentId, projectId));
  }, [sync, environmentId, projectId]);

  // Switching projects clears the store's revision, and the new project can share the old one's
  // revision number, so this re-runs per target and drops the old project's pending timer.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounces to the engine's bundle revision, which arrives over SSE.
  useEffect(() => {
    if (!needsSync) return;
    const timer = window.setTimeout(() => {
      const store = sync.read();
      store.setTarget(inkApiTarget(environmentId, projectId));
      store.setRevision(revision);
    }, REFETCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [sync, revision, environmentId, projectId, needsSync]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refreshes on window focus so bench edits made in Settings appear immediately.
  useEffect(() => {
    const onFocus = () => {
      if (sync.read().revision !== null) sync.refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [sync]);
}

// Debounce fetching, but retire prices and vendor actions as soon as the model changes.
useInkViewerStore.subscribe((next, previous) => {
  const before = previous.engineState;
  const after = next.engineState;
  const opening = Boolean(
    next.openingModelPath && next.openingModelPath !== previous.openingModelPath,
  );
  if (
    opening ||
    before?.project !== after?.project ||
    before?.instanceId !== after?.instanceId ||
    (before?.fileAbs || before?.file) !== (after?.fileAbs || after?.file) ||
    before?.target !== after?.target ||
    before?.bundleRevision !== after?.bundleRevision ||
    before?.sourceFingerprint !== after?.sourceFingerprint ||
    (isInkBuildReady(before) && !isInkBuildReady(after)) ||
    // A rebuild that fails drops the parts it kept.
    (before?.build?.state === "building" &&
      after?.build?.state !== "building" &&
      !isInkBuildReady(after))
  ) {
    // An edit keeps the last parts dimmed while it rebuilds; a failed build or another model drops them.
    const keepParts =
      !opening &&
      isSameOpenModel(before, after) &&
      after?.build?.state !== "failed" &&
      after?.build?.state !== "empty";
    useInkProcurementStore.getState().retireRevision({ keepParts });
  }
});

/** Null when signed out, undefined until the stored session has loaded. */
const accountUser = () => {
  const state = inkAccount?.getState();
  if (state?._tag === "Loading") return undefined;
  return state?._tag === "SignedIn" ? state.identity.userId : null;
};
let pricedAs = accountUser();
inkAccount?.subscribe(() => {
  const user = accountUser();
  // Token refreshes notify too, and keep the same user.
  if (user === undefined || user === pricedAs) return;
  const changed = pricedAs !== undefined;
  pricedAs = user;
  if (changed) useInkProcurementStore.getState().dropLivePrices();
});

const PROCUREMENT_SYNC: InkRevisionSync = {
  read: () => useInkProcurementStore.getState(),
  refresh: () => {
    const store = useInkProcurementStore.getState();
    // Focus can reveal a bench edit. Only a changed profile should restart
    // a slow list or replace a usable order.
    if (store.partsPanels > 0) void store.loadShop();
  },
};

/**
 * Retire stale orders immediately, and build the next one only while Parts is open.
 */
export function useInkProcurementSync(
  bundleRevision: number | null | undefined,
  target?: InkApiTarget | null,
): void {
  // A switch can end at the same revision, even in the same batch of engine events.
  // Re-arm the timer when the previous order was cleared.
  const needsSync = useInkProcurementStore(
    (s) => s.revision !== (bundleRevision ?? null) && (bundleRevision == null || s.partsPanels > 0),
  );
  useInkRevisionSync(PROCUREMENT_SYNC, bundleRevision, target, needsSync);
}
