export const WRAPPED_FROM = "2026-01-01T00:00:00.000Z";
export const WRAPPED_UNTIL = "2026-12-22T00:00:00.000Z";
export const COMPARED_FROM = "2026-11-22T00:00:00.000Z";

// The server only exposes model names for these public releases from vendor listings.
export const EVERYONE = {
  launched: {
    "claude-opus-5-5": true,
    "gpt-6-sol": true,
    "gpt-6-luna": true,
    "claude-sonnet-5-5": true,
    "gpt-6.1-sol": true,
    "claude-haiku-5-5": true,
    "gpt-6.1-terra": true,
    "claude-fable-5-2": true,
    "gemini-4-carbon": true,
    "gpt-6.2-sol": true,
    "gpt-6.2-astra": true,
    "gemini-4-neon": true,
    "gpt-6.3-astra": true,
    "claude-sonnet-5-6": true,
    "claude-opus-5-6": true,
  },
} as const;
