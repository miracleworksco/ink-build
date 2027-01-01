import type { DesktopUpdateState } from "@t3tools/contracts/ipc";

import type { InkCloudStatusPayload } from "../src/ink/inkDiagnostics";

export const accountStatus: InkCloudStatusPayload = {
  configured: true,
  authenticated: true,
  authSource: "token",
  reachable: true,
  endpoint: "https://cloud.ink.test",
  status: "ready",
  commands: [],
  electronicsAvailable: false,
  balance: {
    remainingMicros: 800_000,
    availableMicros: 720_000,
    heldMicros: 80_000,
    weeklyLimitMicros: 1_000_000,
    remainingPercent: 80,
    summary: null,
    resetsAt: "2026-12-23T00:00:00.000Z",
    plan: "pro",
  },
  latencyMs: 42,
  error: null,
};

export const signedInAccount = {
  isLoaded: true,
  isSignedIn: true,
  identity: { userId: "test-user", name: "Alex Lee", email: "alex@example.com", picture: null },
  userId: "test-user",
};

export const availableUpdate: DesktopUpdateState = {
  enabled: true,
  status: "available",
  channel: "latest",
  currentVersion: "1.2.2",
  hostArch: "arm64",
  appArch: "arm64",
  runningUnderArm64Translation: false,
  availableVersion: "1.2.3",
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

export const connectConfig = {
  authkitDomain: "https://auth.ink.test",
  workosClientId: "test-client",
  relayUrl: null,
};

/** Load the browser account with a test AuthKit deployment before importing the app shell. */
export async function loadTestInkAccount() {
  const { stubGlobal } = await import("./render");
  using _bridge = stubGlobal("desktopBridge", { connectConfig });
  const { inkAccount } = await import("../src/cloud/inkAccount");
  if (!inkAccount) throw new Error("Expected a configured Ink account");
  await inkAccount.load();
  return inkAccount;
}
