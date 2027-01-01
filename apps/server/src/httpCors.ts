import { ORCHESTRATION_PROTOCOL_HEADER } from "@t3tools/contracts/environment";

export const browserApiCorsAllowedMethods = ["GET", "POST", "PUT", "DELETE", "OPTIONS"] as const;
export const browserApiCorsAllowedHeaders = [
  "authorization",
  "b3",
  "traceparent",
  "content-type",
  "content-encoding",
  "dpop",
  "if-none-match",
  "if-modified-since",
  // Disk-image previews probe with a suffix range (`bytes=-512`), which is not CORS-safelisted.
  "range",
  "x-ink-cloud-token",
  ORCHESTRATION_PROTOCOL_HEADER,
] as const;
/** Marks a Home card thumbnail as the model's previous render while its current one renders. */
export const INK_THUMBNAIL_STALE_HEADER = "x-ink-thumbnail-stale";
export const browserApiCorsExposedHeaders = [
  "etag",
  "content-range",
  "content-encoding",
  "x-ink-bundle-revision",
  "x-ink-engine-instance",
  INK_THUMBNAIL_STALE_HEADER,
] as const;

export const DESKTOP_RENDERER_ORIGINS = ["t3code://app", "t3code-dev://app"] as const;

/** MCP refuses every browser Origin with 403, so the browser CORS layer must not answer for it. */
export const MCP_HTTP_PATH = "/mcp";
