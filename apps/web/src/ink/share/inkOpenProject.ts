import { parseInkOpenLink, type InkProjectLink } from "@t3tools/shared/inkProjectLinks";
import { create } from "zustand";

/** The published project someone asked to open: one a link named, or "paste" to ask for its address. */
export const useInkOpenProjectStore = create<{
  readonly request: InkProjectLink | "paste" | null;
}>(() => ({ request: null }));

export function askToOpenInkProject(request: InkProjectLink | "paste" | null): void {
  useInkOpenProjectStore.setState({ request });
}

/** Asks about the project an "Open in Ink Build" link names; false when `url` is not one. */
export function openInkProjectLink(url: string): boolean {
  const link = parseInkOpenLink(url);
  if (link) askToOpenInkProject(link);
  return link !== null;
}
