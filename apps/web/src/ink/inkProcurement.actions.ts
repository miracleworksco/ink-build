import { msg } from "gt-react";

import { m } from "../i18n/messages";
import { packSizeProblem, packOf, packsToOrder, toOrder } from "./inkProcurement.money";
import { stockNumber } from "./inkProcurement.facts";
import type { OrderGroup } from "./inkProcurement.logic";
import { cartLinkOf, estimatesOnly, quotesLive, refused } from "./inkProcurement.quote";
import type {
  BuyItem,
  HandoffAction,
  ProcurementHandoff,
  VendorGroup,
} from "./inkProcurement.types";

/** Quantity to put in a vendor cart: packs, then the vendor minimum, then the design quantity. */
function cartQuantity(item: BuyItem): number {
  const packs = packsToOrder(item);
  if (packs == null) return Math.max(item.quantity, item.min_order_qty ?? 1);
  // LCSC's upload counts individual pieces even for full packs.
  return /^(lcsc|jlcpcb)$/i.test(item.vendor.trim()) ? packs * (packOf(item) ?? 1) : packs;
}

/**
 * `SKU<TAB>QTY` rows for one vendor's lines still to order, with `ink bom`'s cart quantity
 * precedence (`render_vendor_carts`). Lines on the bench or with no part number are left out.
 */
export function orderPadText(group: VendorGroup): string {
  const rows: string[] = [];
  for (const gross of group.items) {
    const item = toOrder(gross);
    if (!item?.has_vendor || packSizeProblem(item) || item.purchase_hold || item.cuts_mm?.length)
      continue;
    const partNumber = stockNumber(item);
    if (!partNumber) continue;
    rows.push(`${partNumber}\t${cartQuantity(item)}`);
  }
  return rows.join("\n");
}

type VendorActionId =
  | "open-cart"
  | "open-checkout"
  | "open-pad"
  | "download-files"
  | "copy-pad"
  | "copy-list"
  | "download-csv";

export interface VendorAction {
  readonly id: VendorActionId;
  readonly label: string;
  /** Opens at the vendor. With `copyText`, the text is on the clipboard when the page opens. */
  readonly url?: string;
  readonly copyText?: string;
  readonly download?: { readonly filename: string; readonly text: string };
  /** The handoff is a private link, such as an editable draft cart. */
  readonly privateLink?: boolean;
}

interface VendorActions {
  /** The one button a vendor gets. Everything else sits in the overflow menu. */
  readonly primary: VendorAction | null;
  readonly menu: readonly VendorAction[];
}

function handoffLink(handoff: ProcurementHandoff): VendorAction | null {
  const action: HandoffAction = handoff.handoff;
  switch (action.kind) {
    case "open_cart_url":
      return {
        id: "open-cart",
        label: m(msg("Open cart")),
        url: action.url,
        privateLink: action.is_private_link,
      };
    case "open_checkout_url":
      return {
        id: "open-checkout",
        label: m(msg("Open cart")),
        url: action.url,
        privateLink: action.is_private_link,
      };
    case "copy_order_pad": {
      // A bulk order needs actual rows to copy before opening the upload page.
      const pad =
        typeof action.paste_text === "string" && action.paste_text.trim()
          ? { copyText: action.paste_text }
          : {};
      if (action.upload_url && pad.copyText) {
        return { id: "open-pad", label: m(msg("Bulk order")), url: action.upload_url, ...pad };
      }
      return pad.copyText ? { id: "copy-pad", label: m(msg("Copy list")), ...pad } : null;
    }
    case "upload_bundle":
      return quotesLive(handoff) && !estimatesOnly(handoff)
        ? null
        : { id: "download-files", label: m(msg("Download files")) };
    case "open_links":
      return action.links.length > 0
        ? { id: "copy-list", label: m(msg("Copy list")), copyText: linksText(action) }
        : null;
    case "unknown":
      return null;
  }
}

/**
 * True when this vendor can be asked live on its own (a quote and a private draft cart) and has
 * not answered yet. Once it has, its section shows the quote and its cart instead.
 */
export function canGetQuote(group: OrderGroup): boolean {
  if (group.vendor === null || group.quote !== null) return false;
  if (group.handoffs.some((handoff) => cartLinkOf(handoff))) return false;
  return group.handoffs.some((handoff) => quotesLive(handoff) && !refused(handoff));
}

export function vendorActions(group: OrderGroup): VendorActions {
  if (group.handoffs.length === 0) {
    return {
      primary: group.listText
        ? { id: "copy-list", label: m(msg("Copy list")), copyText: group.listText }
        : null,
      menu: [],
    };
  }
  if (group.quote?.state === "expired" || group.handoffs.some((h) => refused(h)))
    return { primary: null, menu: [] };
  if (group.priceFreshness === "budgetary_estimate") return { primary: null, menu: [] };
  const links: VendorAction[] = [];
  const menu: VendorAction[] = [];
  const accepted = group.handoffs.filter((h) => !refused(h));
  for (const handoff of accepted) {
    const link = handoffLink(handoff);
    const duplicate = links.some((known) => known.url === link?.url && known.id === link?.id);
    if (link && !duplicate) links.push(link);
    const action = handoff.handoff;
    if (action.kind === "copy_order_pad") {
      if (action.upload_url && action.paste_text.trim()) {
        menu.push({ id: "copy-pad", label: m(msg("Copy list")), copyText: action.paste_text });
      }
      if (action.csv_content) {
        menu.push({
          id: "download-csv",
          label: m(msg("Download CSV")),
          download: { filename: action.filename || "order-pad.csv", text: action.csv_content },
        });
      }
    }
  }
  const cart = links.find((link) => link.id === "open-cart" || link.id === "open-checkout");
  const first = cart ?? links[0] ?? null;
  return { primary: first, menu: [...links.filter((link) => link !== first), ...menu] };
}
/** Failed preflights first, then warnings, then the packet's own order. */
export function sortHandoffs(handoffs: readonly ProcurementHandoff[]): ProcurementHandoff[] {
  const rank = (handoff: ProcurementHandoff) =>
    handoff.preflight.status === "fail" ? 0 : handoff.preflight.status === "warn" ? 1 : 2;
  return handoffs
    .map((handoff, index) => ({ handoff, index }))
    .toSorted((a, b) => rank(a.handoff) - rank(b.handoff) || a.index - b.index)
    .map(({ handoff }) => handoff);
}

/** `name<TAB>qty<TAB>url` rows for an `open_links` handoff. */
function linksText(action: Extract<HandoffAction, { kind: "open_links" }>): string {
  return action.links.map((link) => `${link.name}\t${link.quantity}\t${link.url}`).join("\n");
}
