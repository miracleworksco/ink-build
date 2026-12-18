import { useGT } from "gt-react";
import { InfoIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";

import { InkPartsSidebarPanel } from "./InkPartsSidebarPanel";
import { scopeCatalogToProject } from "./inkProjectsHome.logic";
import type { BomReport, OrderPacket } from "./inkProcurement.types";
import { bomReportOf, planStateOf, useInkProcurementStore } from "./useInkProcurement";
import { matchesPartPath, useInkViewerStore } from "./viewer/viewerStore";
import { animateCamera } from "./inkStageFocus";

const CONCEPT_STATUS_RE = /^(concept|stand[-_ ]?in|placeholder|skeleton|draft)$/i;
const CONCEPT_NOTE_RE = /\b(concept|stand[- ]?in|placeholder)\b/i;

function isConceptEntry(entry: unknown): boolean {
  if (!entry || typeof entry !== "object") return false;
  const record = entry as Record<string, unknown>;
  if (typeof record.status === "string" && CONCEPT_STATUS_RE.test(record.status.trim())) {
    return true;
  }
  for (const key of ["notes", "reason", "classification_reason"] as const) {
    const value = record[key];
    if (typeof value === "string" && CONCEPT_NOTE_RE.test(value)) {
      return true;
    }
  }
  return false;
}

function collectConceptPartNames(bom: BomReport | null): readonly string[] {
  if (!bom) return [];
  const names: string[] = [];
  const seen = new Set<string>();
  const inspect = (entry: { readonly name: string }) => {
    if (!isConceptEntry(entry)) return;
    const label = entry.name.trim();
    if (!label || seen.has(label.toLowerCase())) return;
    seen.add(label.toLowerCase());
    names.push(label);
  };
  for (const group of bom.buy_by_vendor) {
    for (const item of group.items) inspect(item);
  }
  for (const part of bom.print_3d) inspect(part);
  for (const part of bom.cnc_laser) inspect(part);
  for (const part of bom.unclassified) inspect(part);
  return names;
}

/** A vendor handoff can use its own line id for a placement from the BOM. */
function selectedPartIds(bom: BomReport | null, packet: OrderPacket | null, path: string) {
  const parts = bom
    ? [
        ...bom.buy_by_vendor.flatMap((group) => group.items),
        ...bom.print_3d,
        ...bom.cnc_laser,
        ...bom.unclassified,
      ]
    : [];
  const items = packet
    ? [...packet.handoffs, ...(packet.custom_fabrication ?? [])].flatMap((handoff) => handoff.items)
    : [];
  const all = [...items, ...parts];
  const match =
    all.find((part) => part.instance_paths?.includes(path)) ??
    all.find((part) => part.instance_paths?.some((query) => matchesPartPath(query, path))) ??
    all.find((part) => !part.instance_paths?.length && matchesPartPath(part.name, path));
  if (!match) return [];
  const line =
    items.find((item) => item.line_id && item.line_id === match.line_id) ??
    items.find((item) => item.id === match.id) ??
    items.find((item) => item.name === match.name && !item.instance_paths?.length);
  return [match.line_id, line?.line_id, match.id, line?.id, match.name].filter((id): id is string =>
    Boolean(id),
  );
}

/** Both the vendor list and spreadsheet expose the same row ids. Search, layout switches,
 * and Back can remount the selected row without changing the viewer selection. */
function useSelectedRow(bom: BomReport | null) {
  const ref = useRef<HTMLDivElement>(null);
  const path = useInkViewerStore((state) => state.selectedPart?.part);
  const packet = useInkProcurementStore((state) => planStateOf(state.plan)?.packet ?? null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal the selected row inside the panel's scroll viewport without taking keyboard focus
  useLayoutEffect(() => {
    const panel = ref.current;
    if (!panel || !path) return;
    const ids = selectedPartIds(bom, packet, path);
    if (!ids.length) return;
    let selected: HTMLElement | undefined;
    const clear = () => {
      selected?.removeAttribute("data-part-selected");
      selected?.removeAttribute("aria-current");
    };
    const reveal = () => {
      if (selected && panel.contains(selected) && ids.includes(selected.dataset.partId ?? ""))
        return;
      const rows = [...panel.querySelectorAll<HTMLElement>("[data-part-open]")];
      const row = ids
        .map((id) => rows.find((element) => element.dataset.partId === id))
        .find(Boolean);
      if (row === selected) return;
      clear();
      selected = row;
      if (!row) return;
      row.dataset.partSelected = "true";
      row.setAttribute("aria-current", "true");
      const viewport = row.closest('[data-slot="scroll-area-viewport"]') ?? panel;
      const bounds = viewport.getBoundingClientRect();
      const rect = row.getBoundingClientRect();
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        row.scrollIntoView({ block: "nearest", behavior: animateCamera() ? "smooth" : "instant" });
      }
    };
    reveal();
    const observer = new MutationObserver(reveal);
    observer.observe(panel, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      clear();
    };
  }, [path, bom, packet]);
  return ref;
}

/** The right panel's Parts surface, wired to show any part in the live 3D viewer. */
export function InkPartsSurface() {
  const gt = useGT();
  const focusPart = useInkViewerStore((state) => state.actions.focusPart);
  const bomState = useInkProcurementStore((state) => state.bom);
  const panelRef = useSelectedRow(bomReportOf(bomState));
  const status = useInkViewerStore(({ engineState: engine, openingModelPath }) => {
    if (!engine || openingModelPath) return null;
    if (engine.build?.state === "failed") return "failed";
    if (engine.fileAbs || engine.file || engine.build?.state === "building" || !engine.catalog)
      return null;
    return scopeCatalogToProject(engine.catalog, engine.project).length ? "choose" : "empty";
  });
  if (status) {
    return (
      <p role="status" className="m-auto px-6 py-10 text-center text-xs text-muted-foreground">
        {status === "failed"
          ? gt`Fix the model error first`
          : status === "choose"
            ? gt`Choose a model`
            : gt`No models yet`}
      </p>
    );
  }

  const conceptParts = collectConceptPartNames(bomReportOf(bomState));

  return (
    <div
      ref={panelRef}
      className="flex min-h-0 flex-1 flex-col [&_[data-part-selected=true]]:bg-primary/10 [&_[data-part-selected=true]]:ring-1 [&_[data-part-selected=true]]:ring-primary/25 [&_[data-part-selected=true]]:ring-inset"
    >
      {conceptParts.length > 0 ? (
        <div
          role="status"
          data-ink-concept-notice
          className="flex shrink-0 items-start gap-2 border-b border-border/60 bg-warning/8 px-3 py-2 text-xs text-muted-foreground"
        >
          <InfoIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warning-foreground" />
          <details className="min-w-0 flex-1">
            <summary className="cursor-pointer font-medium text-foreground/85">
              {conceptParts.length === 1
                ? gt`1 concept part · Not orderable`
                : gt`${{ count: conceptParts.length }} concept parts · Not orderable`}
            </summary>
            <ul className="mt-1 max-h-32 overflow-auto wrap-anywhere">
              {conceptParts.map((name) => (
                <li key={name}>{name}</li>
              ))}
            </ul>
          </details>
        </div>
      ) : null}
      <InkPartsSidebarPanel onFocusPart={focusPart} />
    </div>
  );
}
