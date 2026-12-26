import { useGT } from "gt-react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { Switch } from "../components/ui/switch";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import {
  INK_VIEWPORT_QUALITIES,
  isInkViewportQuality,
  useInkViewerStore,
  type InkViewportQuality,
} from "./viewer/viewerStore";

/** Viewer preferences are saved on this device and applied live. */
export function InkViewportSettingsSection() {
  const gt = useGT();
  const quality = useInkViewerStore((state) => state.quality);
  const resolved = useInkViewerStore((state) => state.resolvedQuality);
  const setQuality = useInkViewerStore((state) => state.setQuality);
  const projection = useInkViewerStore((state) =>
    state.orthographic ? "orthographic" : "perspective",
  );
  const toggleProjection = useInkViewerStore((state) => state.toggleProjection);
  const trackpadPan = useInkViewerStore((state) => state.trackpadPan);
  const setTrackpadPan = useInkViewerStore((state) => state.setTrackpadPan);

  const labels: Record<InkViewportQuality, string> = {
    auto: gt`Auto`,
    performance: gt({ context: "3D viewer quality tier" })`Performance`,
    standard: gt({ context: "3D viewer quality tier" })`Standard`,
    studio: gt({ context: "3D viewer quality tier" })`Studio`,
  };
  const descriptions: Record<InkViewportQuality, string> = {
    auto: gt`${{ tier: labels[resolved] }} right now`,
    performance: gt`Faster rendering, single-layer glass`,
    standard: gt`Shadows and multi-layer glass`,
    studio: gt`Live ambient occlusion and full-resolution shadows`,
  };

  return (
    <SettingsSection id="ink-viewport" title={gt`3D viewer`}>
      <SettingsRow
        title={gt`Quality`}
        description={
          <span aria-live="polite" className="block text-balance text-foreground/85">
            {descriptions[quality]}
          </span>
        }
        devicePreference
        control={
          <ToggleGroup
            aria-label={gt`3D viewer quality`}
            variant="segmented"
            size="sm"
            className="grid w-full grid-cols-2 @min-[32rem]/settings-row:flex @min-[32rem]/settings-row:w-fit"
            value={[quality]}
            onValueChange={(next) => {
              const chosen = next[0];
              if (isInkViewportQuality(chosen)) setQuality(chosen);
            }}
          >
            {INK_VIEWPORT_QUALITIES.map((tier) => (
              <Toggle key={tier} value={tier}>
                {labels[tier]}
              </Toggle>
            ))}
          </ToggleGroup>
        }
      />
      <SettingsRow
        title={gt`Projection`}
        description={gt`Press P in the viewer to switch.`}
        devicePreference
        control={
          <ToggleGroup
            aria-label={gt`Projection`}
            variant="segmented"
            size="sm"
            value={[projection]}
            onValueChange={([next]) => {
              if (next && next !== projection) toggleProjection();
            }}
          >
            <Toggle value="perspective">{gt`Perspective`}</Toggle>
            <Toggle value="orthographic">{gt`Orthographic`}</Toggle>
          </ToggleGroup>
        }
      />
      <SettingsRow
        title={gt`Trackpad: two-finger pan`}
        description={gt`Two fingers move the model and a pinch zooms. Off, scrolling zooms.`}
        devicePreference
        control={
          <Switch
            checked={trackpadPan}
            onCheckedChange={setTrackpadPan}
            aria-label={gt`Trackpad: two-finger pan`}
          />
        }
      />
    </SettingsSection>
  );
}
