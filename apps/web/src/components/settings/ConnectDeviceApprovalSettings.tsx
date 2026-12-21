import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { AuthConnectDevice, EnvironmentId } from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as DateTime from "effect/DateTime";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import type { ServerPairingLinkRecord } from "~/environments/primary";
import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { useClientSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  connectDeviceName,
  describeConnectDeviceClient,
  formatAccessTimestamp,
} from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

type DeviceAction = "approve" | "deny" | "revoke";

function reportFailure(
  title: string,
  result: Parameters<typeof isAtomCommandInterrupted>[0],
  m: M,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title,
      description:
        error instanceof Error
          ? (thrownErrorMessage(error, m) ?? error.message)
          : m(msg("An error occurred.")),
    }),
  );
}

export function ConnectDeviceApprovalSettings({
  environmentId,
  requests,
  devices,
  canWrite,
  requestRevoke,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<ServerPairingLinkRecord>;
  readonly devices: ReadonlyArray<AuthConnectDevice>;
  readonly canWrite: boolean;
  /** Revokes now, or first asks to turn approval on when it is off. */
  readonly requestRevoke: (title: string, revoke: () => Promise<void>) => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const revoke = useAtomCommand(authEnvironment.revokeConnectDevice, { reportFailure: false });
  const [pending, setPending] = useState<{
    id: string;
    action: DeviceAction;
  } | null>(null);

  const run = async (id: string, action: DeviceAction, execute: () => Promise<void>) => {
    setPending({ id, action });
    await execute().finally(() => setPending(null));
  };

  return (
    <SettingsSection id="connect-devices" title={gt`Ink Connect devices`}>
      {requests.map((request) => {
        const connectRequest = request.connectDeviceRequest;
        if (!connectRequest) return null;
        const action = pending?.id === request.id ? pending.action : null;
        return (
          <div key={request.id} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
                <p className="text-sm font-medium text-foreground">
                  <T>
                    Waiting for approval ·{" "}
                    <span className="inline-block rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono font-semibold tracking-wider whitespace-nowrap tabular-nums">
                      <Var>{connectRequest.verificationCode}</Var>
                    </span>
                  </T>
                </p>
                <p className="text-xs text-muted-foreground">
                  {describeConnectDeviceClient(connectRequest, resolve)}
                </p>
                <p className="text-xs text-foreground">
                  <T>Approve only if the other device shows this code.</T>
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canWrite || pending !== null}
                  onClick={() =>
                    void run(request.id, "deny", async () => {
                      return reportFailure(
                        gt`Could not deny the device`,
                        await deny({ environmentId, input: { id: request.id } }),
                        resolve,
                      );
                    })
                  }
                >
                  {action === "deny" ? gt`Denying…` : gt`Deny`}
                </Button>
                <Button
                  size="xs"
                  disabled={!canWrite || pending !== null}
                  onClick={() =>
                    void run(request.id, "approve", async () => {
                      return reportFailure(
                        gt`Could not approve the device`,
                        await approve({ environmentId, input: { pairingLinkId: request.id } }),
                        resolve,
                      );
                    })
                  }
                >
                  {action === "approve" ? gt`Approving…` : gt`Approve`}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
      {devices.map((device) => {
        const busy = pending?.id === device.proofKeyThumbprint && pending.action === "revoke";
        return (
          <div key={device.proofKeyThumbprint} className={ITEM_ROW_CLASSNAME}>
            <div className={ITEM_ROW_INNER_CLASSNAME}>
              <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
                <p className="text-sm font-medium text-foreground">
                  {describeConnectDeviceClient(device, resolve)}
                </p>
                <p className="text-xs text-muted-foreground">
                  <span className="font-mono tabular-nums">{device.verificationCode}</span>
                  <span aria-hidden> · </span>
                  <T>
                    Trusted since{" "}
                    <Var>
                      {formatAccessTimestamp(
                        DateTime.formatIso(device.approvedAt),
                        timestampFormat,
                      )}
                    </Var>
                  </T>
                </p>
              </div>
              <div className="flex w-full shrink-0 items-center gap-2 sm:w-auto sm:justify-end">
                <Button
                  size="xs"
                  variant="destructive-outline"
                  disabled={!canWrite || pending !== null}
                  onClick={() =>
                    requestRevoke(gt`Revoke ${{ name: connectDeviceName(device, resolve) }}?`, () =>
                      run(device.proofKeyThumbprint, "revoke", async () => {
                        return reportFailure(
                          gt`Could not revoke the device`,
                          await revoke({
                            environmentId,
                            input: { proofKeyThumbprint: device.proofKeyThumbprint },
                          }),
                          resolve,
                        );
                      }),
                    )
                  }
                >
                  {busy ? gt`Revoking…` : gt`Revoke`}
                </Button>
              </div>
            </div>
          </div>
        );
      })}
      {devices.length === 0 && requests.length === 0 ? (
        <div className={ITEM_ROW_CLASSNAME}>
          <p className="text-xs text-muted-foreground">
            <T>No device has connected through Ink Connect yet.</T>
          </p>
        </div>
      ) : null}
    </SettingsSection>
  );
}
