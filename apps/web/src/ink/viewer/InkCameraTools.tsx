import { useGT } from "gt-react";
import { CameraIcon, ChevronDownIcon, DownloadIcon } from "lucide-react";
import { useState, type RefObject } from "react";

import { downloadBlob } from "../../components/media/mediaContent";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { SharedTooltipTrigger } from "../../components/ui/shared-tooltip";
import { toastManager } from "../../components/ui/toast";
import { writePngToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { withViewportScene } from "./stageFrame";
import { useInkViewerStore } from "./viewerStore";

const tool = cn(
  INK_INSET_FOCUS_RING,
  "inline-flex h-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-foreground/5 hover:text-foreground disabled:cursor-wait disabled:opacity-50",
);

export function InkCameraTools({
  viewportRef,
}: {
  readonly viewportRef: RefObject<ViewportHandle | null>;
}) {
  const gt = useGT();
  const measuring = useInkViewerStore((s) => s.measuring);
  const ortho = useInkViewerStore((s) => s.orthographic);
  const toggle = useInkViewerStore((s) => s.toggleProjection);
  const [busy, setBusy] = useState(false);
  const label = ortho ? gt`Switch to perspective` : gt`Switch to orthographic`;
  const copy = gt`Copy image`;
  async function snapshot(save: boolean) {
    const viewport = viewportRef.current;
    if (!viewport || busy) return;
    setBusy(true);
    // Queue behind inspections that temporarily replace the displayed assembly.
    const capture = () => withViewportScene(viewport, () => viewport.player.captureCanvasPng());
    try {
      if (save) {
        downloadBlob(await capture(), "viewport.png");
      } else {
        await writePngToClipboard(capture);
        toastManager.add({ type: "success", title: gt`Viewport image copied`, timeout: 1800 });
      }
    } catch {
      toastManager.add({
        type: "error",
        title: save
          ? gt`Could not save viewport image`
          : gt`Could not copy image. Try Save PNG instead.`,
      });
    }
    setBusy(false);
  }
  return (
    <div
      data-ink-camera-tools=""
      className={cn(
        "surface-glass pointer-events-auto absolute top-full right-1/2 flex translate-x-1/2 items-center rounded-lg border border-border/60 text-foreground/85 shadow-xs",
        // Leave the model pickable while measuring. The cube still reveals its tools.
        measuring &&
          "pointer-events-none opacity-0 group-focus-within/view-cube:pointer-events-auto group-focus-within/view-cube:opacity-100 group-hover/view-cube:pointer-events-auto group-hover/view-cube:opacity-100",
      )}
    >
      <SharedTooltipTrigger
        side="bottom"
        label={gt`${{ label }} (P)`}
        render={
          <button
            type="button"
            className={cn(tool, "min-w-12 px-1.5 text-xs font-medium")}
            aria-label={label}
            aria-keyshortcuts="P"
            onClick={toggle}
          />
        }
      >
        {ortho ? gt`Ortho` : gt`Persp`}
      </SharedTooltipTrigger>
      <span className="h-3.5 w-px bg-border" />
      <SharedTooltipTrigger
        side="bottom"
        label={copy}
        render={
          <button
            type="button"
            className={cn(tool, "w-7")}
            aria-label={copy}
            disabled={busy}
            onClick={() => void snapshot(false)}
          />
        }
      >
        <CameraIcon className="size-4" />
      </SharedTooltipTrigger>
      <Menu>
        <MenuTrigger
          aria-label={gt`Snapshot options`}
          disabled={busy}
          render={<button type="button" className={cn(tool, "w-6")} />}
        >
          <ChevronDownIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup data-ink-solid-surface="" align="end">
          <MenuItem onClick={() => void snapshot(true)}>
            <DownloadIcon />
            {gt`Save PNG…`}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </div>
  );
}
