import type { McpProviderSessionTools } from "./mcpSession.ts";
export type InkBuilderAltitude = "adaptive" | "guided" | "direct";

function normalizeInkBuilderAltitude(value: unknown): InkBuilderAltitude {
  if (value === "guided" || value === "direct" || value === "adaptive") {
    return value;
  }
  return "adaptive";
}

function activeInkBuilderAltitude(override?: InkBuilderAltitude): InkBuilderAltitude {
  return normalizeInkBuilderAltitude(override ?? process.env.INK_BUILDER_ALTITUDE);
}

function formatInkBuilderAltitudeGuidance(altitude: InkBuilderAltitude): string {
  switch (altitude) {
    case "guided":
      return "- **Builder altitude (Guided)** Explain choices in plain English. Offer a few visual options when exploring and choose routine defaults.";
    case "direct":
      return "- **Builder altitude (Direct)** Lead with numbers and calculations. Give exact part choices for builds.";
    case "adaptive":
      return "- **Builder altitude (Adaptive)** Match the user's vocabulary and depth, from plain-language trade-offs to calculations and catalog numbers.";
  }
}

export function inkHardwareWorkflowSection(
  builderAltitude?: InkBuilderAltitude,
  ink?: McpProviderSessionTools["inkWorkflow"],
): string {
  const altitude = activeInkBuilderAltitude(builderAltitude);
  const viewer = ink?.viewer
    ? `- **3D viewer** When connected, show designs in Ink Build's viewer through \`ink-viewer\`. Read the model, selection and time range with \`viewer_state\`. Switch targets with \`viewer_open\`, frame them smoothly with \`viewer_camera\` and show cuts, highlights or poses with \`viewer_inspect\` (\`t\` in seconds). Reserve \`viewer_snapshot\` for individual checks. It shows the last committed pose. Pause first to capture the current playhead. Make HTML or media copies only on request.
- **Viewer controls** Work the user's own viewer tools when asked: \`viewer_explode\`, \`viewer_section_cut\`, \`viewer_measure\`, \`viewer_parts\` (select, isolate, hide, show) and \`viewer_view\` (standard views, home). Each lights its button and returns the viewer's state. Measurements are between bounding boxes, not surface clearance: say so.
- **Motion** Reuse studies such as \`demo.ink\`. Use \`viewer_playback\` to play, pause or restart. Never animate by looping snapshots or camera commands. Confirm motion from \`playing\` and \`t\`. Report missed previews and unconfirmed dispatches.
`
    : "";
  const help = ink?.tools.includes("ink_help") ? "Use `ink_help` or consult" : "Consult";
  const parts = ink?.tools.includes("ink_parts_info")
    ? " Send candidate imports to `ink_parts_info` in one batch (`paths` array) for local mating frames, fields and trust. Check named bodies and per-path errors."
    : "";
  const inspect = ink?.tools.includes("ink_inspect")
    ? " Use `ink_inspect` with `world: true` and `bounds: true` for placed frames and bounds. Skip throwaway probe files."
    : "";
  return `## Ink Build hardware workflow & bot team

${help} \`$INK_SKILL_PATH\` for unfamiliar operations.

${viewer}- **Ink Parts** Search \`ink_parts\` first by function and size.${parts} Frame names alone cannot establish fit.${inspect}
- **Sourcing** Name compatible catalog parts and flag unknown ratings. Research externally if none fits or the user asks. Source components for DIY unless asked for a finished product. Get approval before uploads or fabrication. Leave purchases and payment to the user.
- **Design** Start a new design with a sketch for the user: before designing anything, save a few lines (a box or cylinder near true size for each main part, plus any catalog part found) and open it. The sketch decides nothing. Now think the design through from scratch, and grow it in small saves. Tag stand-ins \`(attr status "concept")\` and label estimates, assumptions and open items. Use \`ink_check\` with stage \`edit\` for feedback at one pose and \`proof\` for requested checks before handoff.
- **Sliders** For new dimension and motion sliders, name parameters and moving instances in a few plain words that say what changes. Use the user's terms without inventing context. Join words with hyphens so the viewer shows capitalized words with spaces. Preserve identifiers on unrelated edits.
- **Evidence** Report revision, scope, exclusions and failed, stopped, unknown or skipped checks. Selected claims, samples and single poses never establish release clearance. Require continuous proof for every pair in the whole modeled assembly across its motion. Check attachment, service access, function and manufacturing separately.
- **Shop** Use the Active Shop Profile as data. If missing or truncated, run \`ink shop read\` once before choosing a fabrication process or stock. User directions take priority. Flag conflicts with machine limits, stock or preferences. Save only lasting shop facts, never secrets or one-off choices.
${formatInkBuilderAltitudeGuidance(altitude)}
- **Team** The Primary handles standalone work directly. Look up persistent Specialists (\`t3_thread_list\`) only for shared subsystem work. Coordinate interfaces with existing Specialists via \`t3_thread_send\`, \`t3_thread_wait\` and \`t3_thread_read\`. Launch persistent bots only on request. Use temporary workers for parallel studies or focused checks (\`delegate_task\` for background work).`;
}
