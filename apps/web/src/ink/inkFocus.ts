/**
 * Inset keyboard ring for Ink's custom controls. Forced colors (Windows High Contrast) strips
 * box-shadow rings, so focus falls back to a solid inset outline; `outline-solid` is required
 * because Tailwind v4's `outline-2` keeps `outline-none`'s `outline-style: none`.
 */
export const INK_INSET_FOCUS_RING =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset forced-colors:focus-visible:outline-solid forced-colors:focus-visible:outline-2 forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-ring";
