import { useGT } from "gt-react";
import { CameraIcon } from "lucide-react";
import { useState, type RefObject } from "react";

import { downloadBlob } from "../../components/media/mediaContent";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../components/ui/menu";
import { toastManager } from "../../components/ui/toast";
import { writePngToClipboard } from "../../hooks/useCopyToClipboard";
import { cn } from "../../lib/utils";
import { INK_INSET_FOCUS_RING } from "../inkFocus";
import type { ViewportHandle } from "../vendor/ink-viewport.js";
import { withViewportScene } from "./stageFrame";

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
  const [busy, setBusy] = useState(false);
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
    <Menu>
      <MenuTrigger
        data-ink-camera-tools=""
        aria-label={gt`Snapshot options`}
        title={gt`Snapshot options`}
        render={
          <button
            type="button"
            className={cn(
              tool,
              "surface-glass pointer-events-auto absolute top-full left-1/2 w-7 rounded-l-none rounded-r-lg border border-l-0 border-border/60 text-foreground/80 shadow-xs",
            )}
          />
        }
      >
        <CameraIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup data-ink-solid-surface="" align="end">
        <MenuItem disabled={busy} onClick={() => void snapshot(false)}>
          {copy}
        </MenuItem>
        <MenuItem disabled={busy} onClick={() => void snapshot(true)}>{gt`Save PNG…`}</MenuItem>
      </MenuPopup>
    </Menu>
  );
}
