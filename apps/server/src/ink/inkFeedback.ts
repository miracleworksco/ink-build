import { AgentFeedbackKind } from "@t3tools/contracts/agentFeedback";
import { resolveTelemetryStatus } from "@t3tools/shared/otelEnvironment";
import * as Schema from "effect/Schema";
import { InkFeedbackSubject, type FeedbackReport } from "../feedback/FeedbackReport.ts";

const validSubject = Schema.is(InkFeedbackSubject);
const validKind = Schema.is(AgentFeedbackKind);

// Keep the destination independent of cloud compute, telemetry and account settings.
// Never spread a local report onto the wire. It may include older clients' conversations.
export async function sendInkFeedback(
  report: Omit<FeedbackReport, "sent">,
  send: typeof globalThis.fetch = globalThis.fetch,
): Promise<boolean> {
  const { kind, subject, userRequested, expected, actual, workaround } = report;
  if (!validSubject(subject) || !validKind(kind)) return false;
  const doNotTrack = resolveTelemetryStatus({ env: process.env }).lockDetail === "DO_NOT_TRACK";
  if (!userRequested && doNotTrack) return false;
  const response = await send("https://inkbuild.com/api/v1/studio-feedback", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind,
      subject,
      ...(userRequested ? { details: { expected, actual, workaround } } : {}),
    }),
  });
  await response.body?.cancel();
  return response.status === 204;
}
