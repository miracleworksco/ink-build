import type { WrappedFamily } from "@t3tools/contracts/wrapped";

const DRIVER_FAMILY: Readonly<Record<string, WrappedFamily>> = {
  claudeAgent: "claude",
  codex: "codex",
  antigravity: "gemini",
  cursor: "cursor",
  opencode: "opencode",
  kiro: "kiro",
  muse: "muse",
  pi: "pi",
  fx: "fx",
};

/**
 * What to call the models of providers with no public list to check a name against. An account can
 * list early-access ones, and people share Wrapped, so these go by the provider's own name.
 */
export const WRAPPED_VENDOR_NAMES: Readonly<Record<string, string>> = {
  cursor: "Grok Build",
  grok: "Grok Build",
  kiro: "Kiro",
  muse: "Muse Code",
};

export function wrappedFamilyOf(driver: string | null, model: string): WrappedFamily {
  if (/claude/i.test(model)) return "claude";
  if (/gemini/i.test(model)) return "gemini";
  if (/gpt|codex/i.test(model)) return "codex";
  if (/grok/i.test(model)) return "cursor";
  if (/muse/i.test(model)) return "muse";
  return (driver !== null && DRIVER_FAMILY[driver]) || "other";
}

/**
 * "Claude Opus 5.5" and "Gemini 3.8 Flash (High)" are "Opus 5.5" and "Gemini 3.8 Flash" here.
 * Codex's own list has "GPT-6.3-Astra" for what the manifest calls "GPT-6.3 Astra", and
 * Antigravity's has "Gemini Neon" for "Gemini 4 Neon".
 */
export const wrappedModelName = (name: string) =>
  name
    .replace(/^Claude /u, "")
    .replace(/ \((?:Minimal|Low|Medium|High|Max)\)$/u, "")
    .replace(/^Gemini Neon$/u, "Gemini 4 Neon")
    .replace(
      /^(GPT-[\d.]+)((?:-[A-Z][a-z]+)+)$/u,
      (_, version: string, rest: string) => version + rest.replaceAll("-", " "),
    );
