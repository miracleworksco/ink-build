import { playerFrame } from "./viewportPlayer";
import { inkFetch, inkJsonRequest, sameInkApiTarget } from "../inkApi";
import { sectionCutPlane } from "../inkSectionCut";
import { syncSlicePlane } from "./overlayController";
import { runViewportSnapshot, withViewportScene } from "./stageFrame";
import { asCameraPose, asViewPreset, type InkSseEventPayload, type InkStageRefs } from "./types";
import { parseBundleKey, type BundleLoader } from "./viewportBundles";
import type { ViewportCopy } from "./viewportBoot";
import { useInkViewerStore } from "./viewerStore";

type CanvasSize = Pick<HTMLCanvasElement, "width" | "height">;

// viewer_snapshot gives bounds. Passing both sides to the viewport stretches the image,
// so let its encoder derive the other side from the actual rendered texture.
function snapshotSize(canvas: CanvasSize, request: InkSseEventPayload) {
  const width = request.width ?? 0;
  const height = request.height ?? 0;
  const scaleX = width > 0 ? width / canvas.width : Infinity;
  const scaleY = height > 0 ? height / canvas.height : Infinity;
  if (scaleX >= 1 && scaleY >= 1) return {};
  return scaleX <= scaleY ? { width } : { height };
}

/**
 * Answers the engine's `snapshot_request`s one at a time: waits for the build revision the agent
 * asked about, captures the requested view, and uploads the PNG (or the reason it could not).
 */
export function createSnapshotResponder(input: {
  readonly canvas: CanvasSize;
  readonly refs: Pick<
    InkStageRefs,
    "viewportRef" | "activeTargetRef" | "loadedBundleKeyRef" | "flowLayerRef"
  >;
  readonly projectRoot: string;
  readonly copyRef: {
    readonly current: Pick<ViewportCopy, "viewportUnmounted" | "snapshotUploadFailed">;
  };
  readonly bundles: Pick<BundleLoader, "load">;
  /** Reapply live presentation changes after the player restores its saved state. */
  readonly afterCapture?: (payload: InkSseEventPayload, lostScene: boolean) => Promise<void>;
}) {
  const { refs, projectRoot, copyRef, bundles } = input;
  let snapshotQueue: Promise<void> = Promise.resolve();

  return (payload: InkSseEventPayload, beforeCapture?: () => void) => {
    const requestId = payload.request_id;
    if (!requestId) return Promise.resolve();
    const snapshotTarget = refs.activeTargetRef.current;
    const requestedInstance = useInkViewerStore.getState().engineState?.instanceId;
    const assertCurrent = () => {
      if (!sameInkApiTarget(snapshotTarget, refs.activeTargetRef.current)) {
        throw new Error(copyRef.current.viewportUnmounted);
      }
      const live = useInkViewerStore.getState().engineState?.instanceId;
      const loaded = parseBundleKey(refs.loadedBundleKeyRef.current);
      if (
        requestedInstance &&
        ((live && live !== requestedInstance) ||
          (loaded && loaded.instanceId !== requestedInstance))
      ) {
        throw new Error("Viewport engine instance changed before snapshot");
      }
    };
    const reply = (body: Record<string, unknown>) =>
      inkJsonRequest("/api/ink/snapshot-reply", { requestId, ...body }, snapshotTarget);
    const fail = (message: string) => reply({ error: message }).catch(() => undefined);
    const runCapture = async () => {
      if (!refs.viewportRef.current) {
        await fail(copyRef.current.viewportUnmounted);
        return;
      }
      try {
        const currentState = useInkViewerStore.getState().engineState;
        assertCurrent();
        const expectedInstance = requestedInstance ?? currentState?.instanceId ?? "default";
        let bundle: ArrayBuffer | undefined;
        if (payload.bundle_url != null) {
          // The engine owns this temporary bundle until we reply. Fetch it from
          // the same project as the request, through the normal Ink transport.
          const response = await inkFetch(
            snapshotTarget,
            `/api/ink/snapshot-bundle/${encodeURIComponent(requestId)}`,
            { cache: "no-store" },
          );
          if (!response.ok) throw new Error(`Failed to load snapshot target (${response.status})`);
          bundle = await response.arrayBuffer();
        }
        const minRev = payload.min_bundle_revision;
        const hasSatisfiedRevision = () => {
          if (typeof minRev !== "number" || minRev <= 0) return true;
          const loaded = parseBundleKey(refs.loadedBundleKeyRef.current);
          return (
            loaded !== null && loaded.instanceId === expectedInstance && loaded.revision >= minRev
          );
        };
        if (typeof minRev === "number" && !hasSatisfiedRevision()) {
          assertCurrent();
          // Join a newer live edit rather than superseding it with an older minimum.
          // Ahead of the stream the requested build may belong to an unknown file.
          const known =
            currentState &&
            (currentState.instanceId ?? "default") === expectedInstance &&
            (currentState.bundleRevision ?? 0) >= minRev;
          const expectedKey = `${expectedInstance}:${known ? currentState.bundleRevision : minRev}`;
          const fileKey = known ? (currentState.fileAbs ?? currentState.file ?? null) : null;
          const projectKey = currentState?.project ?? projectRoot;
          await bundles.load(expectedKey, fileKey, projectKey);
        }
        // Re-read the live viewport handle after awaiting bundle load so a GPU reboot never captures the replaced handle.
        const viewport = refs.viewportRef.current;
        if (!viewport) {
          await fail(copyRef.current.viewportUnmounted);
          return;
        }
        const view = asViewPreset(payload.view);
        const pose = asCameraPose(payload.camera);
        const result = await withViewportScene(viewport, async () => {
          if (refs.viewportRef.current !== viewport)
            throw new Error(copyRef.current.viewportUnmounted);
          if (!hasSatisfiedRevision())
            throw new Error(`Viewport did not load build revision ${minRev} before snapshot`);
          assertCurrent();
          if (bundle && !refs.loadedBundleKeyRef.current)
            throw new Error("No open scene to restore after snapshot");
          const scene = refs.loadedBundleKeyRef.current;
          beforeCapture?.();
          // Capturing an override saves and restores the current pose, cancelling any glide.
          // Let the live camera arrive (or yield to input) before borrowing it for the picture.
          const player = playerFrame(viewport.player);
          const deadline = performance.now() + 1500;
          while (player?.fly || player?.zoomLeft) {
            if (document.hidden && player.fly && player.flyTo) {
              // Background tabs suspend the animation clock.
              player.flyTo(player.fly.to, false);
              break;
            }
            if (performance.now() >= deadline)
              throw new Error("Camera is still moving. Retry the snapshot.");
            await new Promise<void>((resolve) => window.setTimeout(resolve, 16));
            if (refs.viewportRef.current !== viewport || refs.loadedBundleKeyRef.current !== scene)
              throw new Error(copyRef.current.viewportUnmounted);
            assertCurrent();
          }
          const revision = viewport.bundleRevision;
          let image;
          let lost = false;
          // The agent asked for the model, not the user's section cut: picture it whole unless
          // the request names its own slice, then put the cut back.
          const userCut = payload.slice ? null : sectionCutPlane();
          if (userCut) viewport.setSlicePlane(null);
          try {
            image = await runViewportSnapshot(viewport, () =>
              viewport.captureSnapshot({
                ...(bundle ? { bundle } : {}),
                ...(payload.slice ? { slice: payload.slice } : {}),
                ...(payload.only?.length ? { only: payload.only } : {}),
                ...(payload.hide?.length ? { hide: payload.hide } : {}),
                ...(view ? { view } : {}),
                ...(pose ? { camera: pose } : {}),
                ...(payload.focus ? { focus: payload.focus } : {}),
                ...(typeof payload.t === "number" && Number.isFinite(payload.t)
                  ? { t: payload.t }
                  : {}),
                ...snapshotSize(input.canvas, payload),
              }),
            );
          } finally {
            if (
              refs.viewportRef.current === viewport &&
              scene &&
              refs.loadedBundleKeyRef.current === scene
            ) {
              if (userCut) syncSlicePlane(refs);
              // Restore the live view even if an engine restart now forbids replying.
              lost = Boolean(
                bundle &&
                (player?.state === null ||
                  player?.passes?.eye === null ||
                  viewport.bundleRevision !== revision ||
                  (!image && revision === null)),
              );
              await input.afterCapture?.(payload, lost);
            }
          }
          if (lost) throw new Error("Viewport could not restore the open scene after snapshot");
          return image;
        });
        if (refs.viewportRef.current !== viewport) {
          await fail(copyRef.current.viewportUnmounted);
          return;
        }
        assertCurrent();
        const uploadResponse = await reply({
          pngBase64: result.pngBase64,
          width: result.width,
          height: result.height,
        });
        if (!uploadResponse.ok) {
          await fail(
            uploadResponse.status === 413
              ? "Snapshot too large. Retry with a smaller width or height."
              : `Snapshot upload failed (${uploadResponse.status})`,
          );
        }
      } catch (error) {
        const message =
          error instanceof Error ? error.message : copyRef.current.snapshotUploadFailed;
        await fail(message);
      }
    };
    snapshotQueue = snapshotQueue.then(runCapture, runCapture);
    return snapshotQueue;
  };
}
