import { afterEach, expect, it, vi } from "vite-plus/test";
import { sendInkFeedback } from "./inkFeedback.ts";

const report = {
  id: "example",
  source: "mcp",
  threadId: null,
  createdAt: "",
  trace: null,
  kind: "missing_capability",
  subject: "parts_motor",
  userRequested: false,
  expected: "A motor",
  actual: "No matches",
  workaround: "",
} as const;

afterEach(() => vi.unstubAllEnvs());

it.each(["1", "true", " yes ", "ON", "y"])(
  "respects DO_NOT_TRACK=%s for automatic reports",
  async (setting) => {
    vi.stubEnv("DO_NOT_TRACK", setting);
    const send = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await sendInkFeedback(report, send)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(await sendInkFeedback({ ...report, userRequested: true }, send)).toBe(true);
    expect(send).toHaveBeenCalledOnce();
  },
);

it("refuses arbitrary subjects even on an approved legacy report", async () => {
  const send = vi.fn(async () => new Response(null, { status: 204 }));
  expect(
    await sendInkFeedback(
      { ...report, subject: "private-project-name", userRequested: true },
      send,
    ),
  ).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
