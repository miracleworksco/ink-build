import { msg, part as gtPart, plural } from "gt-react";

import { rememberComposerImageBytes } from "../components/chat/composerAttachmentFiles";
import { toastManager } from "../components/ui/toast";
import type { ComposerImageAttachment } from "../composerDraftStore";
import { m } from "../i18n/messages";
import { randomUUID } from "../lib/utils";
import {
  MAX_HITS_PER_STROKE,
  buildMarkupContextLine,
  cameraPoseMoved,
  fitMarkupOutputSize,
  formatMarkupFileName,
  renderMarkupStrokes,
  samplePickCoords,
  type MarkupHit,
  type MarkupStroke,
} from "./inkMarkup.logic";
import {
  marksHoldView,
  useInkMarkupStore,
  type InkMarkupAttachment,
  type InkMarkupStageSource,
} from "./inkMarkupStore";
import type { ViewportHandle } from "./vendor/ink-viewport.js";
import { runViewportSnapshot, withViewportScene } from "./viewer/stageFrame";
import { readViewportCameraPose } from "./viewer/types";

const MAX_TOTAL_PICKS = 64;

const nextFrame = () =>
  new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });

/** A picture the viewport is still drawing gets one more look a frame later. */
async function pickOnce(viewport: ViewportHandle, x: number, y: number) {
  const pick = () => viewport.pick(x, y).catch(() => "busy" as const);
  let hit = await pick();
  if (hit === "busy") {
    await nextFrame();
    hit = await pick();
  }
  return hit === "busy" ? null : hit;
}

/** The parts under each stroke, picked one at a time (the viewport serves one pick at once). */
async function pickMarkupHits(
  source: InkMarkupStageSource,
  strokes: readonly MarkupStroke[],
): Promise<MarkupHit[][]> {
  const rect = source.canvas.getBoundingClientRect();
  const out: MarkupHit[][] = [];
  let budget = MAX_TOTAL_PICKS;
  for (const stroke of strokes) {
    const hits: MarkupHit[] = [];
    const seen = new Set<string>();
    for (const [x, y] of samplePickCoords(stroke, rect.width, rect.height)) {
      if (hits.length >= MAX_HITS_PER_STROKE || budget <= 0) break;
      budget -= 1;
      const hit = await pickOnce(source.viewport, rect.left + x, rect.top + y);
      if (!hit || seen.has(hit.path)) continue;
      seen.add(hit.path);
      hits.push({ part: hit.path, point: hit.fromPreviousScene ? null : hit.point });
      if (stroke.tool === "arrow") break;
    }
    out.push(hits);
  }
  return out;
}

function decodePng(base64: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.addEventListener("load", () => resolve(image), { once: true });
    image.addEventListener("error", () => reject(new Error("Could not decode the 3D snapshot.")), {
      once: true,
    });
    image.src = `data:image/png;base64,${base64}`;
  });
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Could not encode the markup image."))),
      "image/png",
    );
  });
}

/** The live WebGPU frame with the strokes drawn over it at its exact pixel size. */
async function compositeMarkup(
  source: InkMarkupStageSource,
  strokes: readonly MarkupStroke[],
  selectedPart: string | null,
): Promise<InkMarkupAttachment | null> {
  const frame = await withViewportScene(source.viewport, async () => {
    const store = useInkMarkupStore.getState();
    if (store.stageSource()?.viewport !== source.viewport || store.strokes !== strokes) return null;
    // The camera, pixels and hits must all belong to the open model. A temporary
    // inspection can move the camera, so check the anchor only after it restores.
    const camera = readViewportCameraPose(source.viewport);
    if (store.anchorPose && camera && cameraPoseMoved(store.anchorPose, camera)) {
      store.noteCameraPose(camera);
      return null;
    }
    const snapshot = await runViewportSnapshot(source.viewport, () =>
      source.viewport.captureSnapshot(),
    );
    const hitsByStroke = await pickMarkupHits(source, strokes);
    return { camera, snapshot, hitsByStroke };
  });
  if (!frame) return null;
  const { camera, snapshot, hitsByStroke } = frame;
  const image = await decodePng(snapshot.pngBase64);
  const [outW, outH] = fitMarkupOutputSize(snapshot.width, snapshot.height);
  const out = document.createElement("canvas");
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D is unavailable.");
  ctx.drawImage(image, 0, 0, outW, outH);
  renderMarkupStrokes(ctx, strokes, outW, outH);
  const bytes = new Uint8Array(await (await canvasToPng(out)).arrayBuffer());
  const fileName = formatMarkupFileName({ strokes, hitsByStroke, selectedPart });
  const file = new File([bytes], fileName, { type: "image/png" });
  rememberComposerImageBytes(file, bytes);
  const contextLine =
    buildMarkupContextLine({ strokes, hitsByStroke, selectedPart, camera }) ??
    "[3D Markup attached]";
  return { file, contextLine };
}

/** The composer clears marks only after accepting the finished image into the draft. */
export async function captureInkMarkupAttachment(
  selectedPart: string | null,
): Promise<InkMarkupAttachment | null> {
  const store = useInkMarkupStore.getState();
  const source = store.stageSource();
  const strokes = store.strokes;
  if (strokes.length === 0 || store.compositing) return null;
  const { marksRevision, composerClaim } = store;
  store.setCompositing(true);
  const result = source
    ? await compositeMarkup(source, strokes, selectedPart).catch((error: unknown) =>
        error instanceof Error ? error : new Error(String(error)),
      )
    : new Error("The 3D viewer is not ready yet.");
  const latest = useInkMarkupStore.getState();
  latest.setCompositing(false);
  // If marks, model, or the active composer changed while compositing, drop the stale outcome.
  if (!result || latest.marksRevision !== marksRevision || latest.composerClaim !== composerClaim) {
    return null;
  }
  if (result instanceof Error) {
    // The viewport's own errors mean nothing to a reviewer; the marks are safe, so offer a retry.
    addMarksToast({
      type: "error",
      title: m(msg("Couldn't capture the 3D markup.")),
      description: m(msg("Your marks are still in the viewer.")),
      action: { label: m(msg("Try again")), run: () => void attachInkMarkup(selectedPart) },
    });
    return null;
  }
  return result;
}

export function inkMarkupComposerImage(attachment: InkMarkupAttachment): ComposerImageAttachment {
  return {
    type: "image",
    inkMarkupContext: attachment.contextLine,
    id: randomUUID(),
    name: attachment.file.name,
    mimeType: "image/png",
    sizeBytes: attachment.file.size,
    previewUrl: URL.createObjectURL(attachment.file),
    file: attachment.file,
  };
}

/**
 * A toast whose action belongs to the marks and composer as they are now. Any change to the marks
 * (a stroke, undo, clear, camera move, model switch) or to the composer closes it, and the action
 * checks both again before it runs.
 */
function addMarksToast(toast: {
  readonly type: "error" | "info";
  readonly title: string;
  readonly description?: string;
  readonly action?: { readonly label: string; readonly run: () => void };
}): () => boolean {
  const { marksRevision, composerClaim } = useInkMarkupStore.getState();
  const current = () => {
    const latest = useInkMarkupStore.getState();
    return latest.marksRevision === marksRevision && latest.composerClaim === composerClaim;
  };
  let id: string | null = null;
  let cleaned = false;
  let unsubscribe: () => void = () => undefined;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    unsubscribe();
  };
  unsubscribe = useInkMarkupStore.subscribe(() => {
    if (id !== null && !current()) {
      cleanup();
      toastManager.close(id);
    }
  });
  id = toastManager.add({
    type: toast.type,
    title: toast.title,
    ...(toast.description ? { description: toast.description } : {}),
    onClose: cleanup,
    data: { onClose: cleanup },
    ...(toast.action
      ? {
          actionProps: {
            children: toast.action.label,
            onClick: () => {
              const valid = current();
              cleanup();
              if (id !== null) toastManager.close(id);
              if (valid) toast.action?.run();
            },
          },
        }
      : {}),
  });
  return () => !cleaned;
}

let holdNoteOpen: () => boolean = () => false;

/**
 * Whether something the person asked to see must wait for their marks, and says so once: flying
 * there would drop the marks and their undo.
 */
export function holdViewForMarks(): boolean {
  if (!marksHoldView()) return false;
  if (!holdNoteOpen())
    holdNoteOpen = addMarksToast({
      type: "info",
      title: m(msg("The view is holding still for your marks")),
      description: m(msg("Attach or clear them to look at something else.")),
    });
  return true;
}

/** Clears the marks from the idle pill, which has no Undo beside it, so a toast carries one. */
export function clearMarksWithUndoToast(): void {
  const store = useInkMarkupStore.getState();
  const count = store.strokes.length;
  if (count === 0) return;
  store.clearStrokes();
  addMarksToast({
    type: "info",
    title: m(
      msg`Cleared ${plural(
        { count },
        { one: gtPart`${{ count }} mark`, other: gtPart`${{ count }} marks` },
      )}`,
    ),
    action: { label: m(msg("Undo")), run: () => useInkMarkupStore.getState().undo() },
  });
}

/** Attach button: composite now and hand the image to the originating chat composer. */
export async function attachInkMarkup(selectedPart: string | null): Promise<void> {
  const { composerClaim, marksRevision } = useInkMarkupStore.getState();
  const attachment = await captureInkMarkupAttachment(selectedPart);
  const latest = useInkMarkupStore.getState();
  if (
    attachment &&
    latest.composerClaim === composerClaim &&
    latest.marksRevision === marksRevision
  ) {
    latest.attachToComposer?.(attachment);
  }
}
