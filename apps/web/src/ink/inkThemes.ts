import { msg } from "gt-react";

// The Workshop inks. The deeper swatch keeps white button labels legible on light paper.
// A colon separates built-ins from user and environment theme IDs, which only allow slugs.
export const WORKSHOP_INKS = [
  { id: "orange", label: msg("Orange Ink"), light: "#ce5826", dark: "#f47b46", action: "#ad441e" },
  { id: "amber", label: msg("Amber Ink"), light: "#bd7416", dark: "#edab45", action: "#925812" },
  { id: "yellow", label: msg("Yellow Ink"), light: "#946c00", dark: "#f5d547", action: "#806000" },
  { id: "green", label: msg("Green Ink"), light: "#1e7a3c", dark: "#62dc83", action: "#176e35" },
  { id: "teal", label: msg("Teal Ink"), light: "#078973", dark: "#2ec1a4", action: "#066f60" },
  { id: "blue", label: msg("Blue Ink"), light: "#317ec1", dark: "#5baeff", action: "#2366a2" },
  { id: "purple", label: msg("Purple Ink"), light: "#6461cc", dark: "#9991f6", action: "#5551b1" },
  { id: "pink", label: msg("Pink Ink"), light: "#c64d78", dark: "#ef79a6", action: "#a83760" },
  { id: "red", label: msg("Red Ink"), light: "#e5484d", dark: "#ff7979", action: "#b6323a" },
  { id: "brown", label: msg("Brown Ink"), light: "#9c6b3c", dark: "#cf9d70", action: "#83572f" },
  { id: "gray", label: msg("Gray Ink"), light: "#7a7a7a", dark: "#b5b5b5", action: "#606060" },
  { id: "black", label: msg("Black Ink"), light: "#18181b", dark: "#e4e4e7", action: "#18181b" },
] as const;
