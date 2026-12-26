import { useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { cn } from "../lib/utils";
import { useViewerPanel } from "./viewer/useViewerEscape";
import { InkMotionSection } from "./InkMotionSection";
import { selectMotionPreview, selectShowControls, useInkViewerStore } from "./viewer/viewerStore";

const BADGE =
  "surface-glass flex h-7 items-center rounded-lg border border-border/60 px-2 text-xs font-medium text-foreground/85 shadow-xs";

function setOpen(motionDockOpen: boolean) {
  useInkViewerStore.setState({ motionDockOpen });
}

function closeMotion() {
  setOpen(false);
}

/** Keep playback and live adjustments reachable while orbiting the model. */
export function InkMotionDock() {
  const gt = useGT();
  const open = useInkViewerStore((s) => s.motionDockOpen);
  const controls = useInkViewerStore(selectShowControls);
  const playback = useInkViewerStore((s) => !!s.motion.span);
  const available = controls || playback;
  const preview = useInkViewerStore(selectMotionPreview);
  useViewerPanel(available && open, closeMotion);
  if (!available && !preview) return null;
  const warn = preview && (!open || !controls);
  const warning = gt`Changes are a preview. Checks apply to the saved model.`;
  return (
    <div
      className="pointer-events-auto absolute top-[calc(100%+2.25rem)] right-0 flex w-full flex-col items-center gap-1.5"
      data-ink-motion-dock=""
      data-ink-viewer-panel=""
      onKeyDown={(event) => {
        if (event.key === "Escape" && available && open && !event.defaultPrevented) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          event.currentTarget.querySelector("button")?.focus();
        }
      }}
    >
      <SharedTooltipTrigger
        label={warning}
        disabled={!warn}
        side="left"
        render={
          available ? (
            <button
              type="button"
              aria-expanded={open}
              aria-description={warn ? warning : undefined}
              className={cn(BADGE, "cursor-pointer gap-1 hover:text-foreground")}
              onClick={() => setOpen(!open)}
            />
          ) : (
            <span role="status" aria-description={warning} className={BADGE} />
          )
        }
      >
        {warn ? gt`Preview` : gt`Motion`}
        {available && <ChevronDownIcon className={open ? "size-3 rotate-180" : "size-3"} />}
      </SharedTooltipTrigger>
      {available && open && (
        <div className="dropdown-glass max-h-[calc(100dvh-17rem)] w-[min(17rem,90vw)] shrink-0 self-end overflow-y-auto overscroll-contain rounded-xl border border-border/60 shadow-sm">
          <InkMotionSection />
        </div>
      )}
    </div>
  );
}
