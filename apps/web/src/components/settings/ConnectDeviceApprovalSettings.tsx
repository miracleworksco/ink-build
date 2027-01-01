import { type AccessPairingLink } from "@t3tools/client-runtime/environment-access";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { useState } from "react";

import { authEnvironment } from "~/state/auth";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { describeConnectDeviceClient } from "./ConnectionsSettings.logic";
import { ITEM_ROW_CLASSNAME, ITEM_ROW_INNER_CLASSNAME } from "./itemRows";
import { SettingsSection } from "./settingsLayout";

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
  canWrite,
}: {
  readonly environmentId: EnvironmentId;
  readonly requests: ReadonlyArray<AccessPairingLink>;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const approve = useAtomCommand(authEnvironment.approveConnectDevice, { reportFailure: false });
  const deny = useAtomCommand(authEnvironment.revokePairingLink, { reportFailure: false });
  const [pending, setPending] = useState<{
    id: string;
    action: "approve" | "deny";
  } | null>(null);

  const run = async (id: string, action: "approve" | "deny", execute: () => Promise<void>) => {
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
                    <span className="font-mono tabular-nums">
                      <Var>{connectRequest.verificationCode}</Var>
                    </span>
                  </T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    <Var>{describeConnectDeviceClient(connectRequest, resolve)}</Var>. Approve only
                    if the device in front of you shows this code.
                  </T>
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
    </SettingsSection>
  );
}
