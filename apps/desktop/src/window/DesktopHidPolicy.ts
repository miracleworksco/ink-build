import type * as Electron from "electron";

import { isSpaceMouseHidDevice as isSpaceMouseDescriptor } from "../../../web/src/ink/vendor/ink-viewport.js";

export { VENDOR_3DCONNEXION, VENDOR_LOGITECH } from "../../../web/src/ink/vendor/ink-viewport.js";

export interface ElectronHidDeviceLike {
  readonly deviceId?: string;
  readonly vendorId?: number;
  readonly productId?: number;
  readonly name?: string;
  readonly productName?: string;
  readonly collections?: ReadonlyArray<{
    readonly usagePage?: number;
    readonly usage?: number;
  }>;
}

/**
 * Returns true strictly for 3Dconnexion 6-DOF SpaceMouse devices (excluding 2D CadMouse and
 * regular Logitech mice/keyboards), by the viewer's own device table.
 */
export function isSpaceMouseHidDevice(device: ElectronHidDeviceLike | null | undefined): boolean {
  return (
    typeof device?.vendorId === "number" &&
    isSpaceMouseDescriptor({ ...device, vendorId: device.vendorId })
  );
}

export interface SpaceMouseHidSession {
  setDevicePermissionHandler?: (
    handler: ((details: Electron.DevicePermissionHandlerHandlerDetails) => boolean) | null,
  ) => void;
  on?: (
    event: "select-hid-device",
    listener: (
      event: Electron.Event,
      details: Electron.SelectHidDeviceDetails,
      callback: (deviceId?: string) => void,
    ) => void,
  ) => unknown;
}

const installedSessions = new WeakSet<object>();

// Chromium serializes standard-scheme origins without a trailing slash, but some Electron paths
// pass `origin.GetURL().spec()`, which keeps it; compare both forms as one.
const normalizeOrigin = (origin: string | null | undefined): string =>
  (origin ?? "").replace(/\/$/, "");

/**
 * Zero-click WebHID for 3Dconnexion SpaceMouse devices, only for Ink's own renderer origin: the
 * main session also serves pages Ink did not write. No permission-check handler: Electron's default
 * allows the `hid` check and denies `deprecated-sync-clipboard-read`; a handler would replace both.
 */
export function installSpaceMouseHidPermissions(
  session: SpaceMouseHidSession,
  appOrigin: string,
): boolean {
  if (installedSessions.has(session)) return false;
  installedSessions.add(session);
  const trustedOrigin = normalizeOrigin(appOrigin);
  const isTrusted = (origin: string | null | undefined) =>
    trustedOrigin !== "" && normalizeOrigin(origin) === trustedOrigin;

  session.setDevicePermissionHandler?.((details) => {
    if (details.deviceType !== "hid" || !isTrusted(details.origin)) return false;
    return isSpaceMouseHidDevice(details.device as ElectronHidDeviceLike);
  });

  session.on?.("select-hid-device", (event, details, callback) => {
    event.preventDefault();
    const match = isTrusted(details.frame?.origin)
      ? details.deviceList.find((device) => isSpaceMouseHidDevice(device as ElectronHidDeviceLike))
      : undefined;
    callback(match?.deviceId ?? "");
  });

  return true;
}
