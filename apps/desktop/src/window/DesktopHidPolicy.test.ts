import { describe, expect, it, vi } from "vite-plus/test";

import {
  VENDOR_3DCONNEXION,
  VENDOR_LOGITECH,
  installSpaceMouseHidPermissions,
  isSpaceMouseHidDevice,
  type SpaceMouseHidSession,
} from "./DesktopHidPolicy.ts";

describe("DesktopHidPolicy", () => {
  it("matches 3Dconnexion 6-DOF SpaceMouse devices and rejects 2D mice", () => {
    expect(
      isSpaceMouseHidDevice({
        vendorId: VENDOR_3DCONNEXION,
        productId: 0xc632,
        name: "3Dconnexion SpaceMouse Pro Wireless",
        collections: [{ usagePage: 0x01, usage: 0x08 }],
      }),
    ).toBe(true);

    expect(
      isSpaceMouseHidDevice({
        vendorId: VENDOR_LOGITECH,
        productId: 0xc626,
        name: "3Dconnexion SpaceNavigator",
      }),
    ).toBe(true);

    // 3Dconnexion CadMouse (2D mouse) must never be authorized
    expect(
      isSpaceMouseHidDevice({
        vendorId: VENDOR_3DCONNEXION,
        productId: 0xc651,
        name: "3Dconnexion CadMouse Wireless",
        collections: [{ usagePage: 0x01, usage: 0x02 }],
      }),
    ).toBe(false);

    // Regular Logitech 2D mouse must never be authorized
    expect(
      isSpaceMouseHidDevice({
        vendorId: VENDOR_LOGITECH,
        productId: 0xc52b,
        name: "Logitech USB Receiver",
        collections: [{ usagePage: 0x01, usage: 0x02 }],
      }),
    ).toBe(false);

    // Unrelated USB HID device
    expect(
      isSpaceMouseHidDevice({
        vendorId: 0x1234,
        productId: 0x5678,
        name: "Generic Keyboard",
      }),
    ).toBe(false);
  });

  const APP_ORIGIN = "t3code://app";
  const SPACEMOUSE = {
    vendorId: VENDOR_3DCONNEXION,
    productId: 0xc635,
    name: "SpaceMouse Compact",
  };
  const DEVICE_LIST = [
    { deviceId: "logi-mouse", vendorId: VENDOR_LOGITECH, productId: 0xc52b, name: "MX Master" },
    {
      deviceId: "sm-pro",
      vendorId: VENDOR_3DCONNEXION,
      productId: 0xc632,
      name: "SpaceMouse Pro Wireless",
    },
  ];

  type DevicePermission = (details: {
    deviceType: string;
    origin: string;
    device: unknown;
  }) => boolean;
  type SelectHid = (
    event: { preventDefault: () => void },
    details: { deviceList: typeof DEVICE_LIST; frame: { origin: string } | null },
    callback: (deviceId?: string) => void,
  ) => void;

  function install(appOrigin = APP_ORIGIN) {
    let devicePermission: DevicePermission | undefined;
    let selectHid: SelectHid | undefined;
    const fakeSession: SpaceMouseHidSession = {
      setDevicePermissionHandler: vi.fn((fn) => {
        devicePermission = fn as unknown as DevicePermission;
      }),
      on: vi.fn((event, fn) => {
        if (event === "select-hid-device") selectHid = fn as unknown as SelectHid;
      }),
    };
    // A real session also has a permission-check handler slot; the policy must leave it alone.
    const setPermissionCheckHandler = vi.fn();
    const session = { ...fakeSession, setPermissionCheckHandler };
    const installed = installSpaceMouseHidPermissions(session, appOrigin);
    const select = (frameOrigin: string | null) => {
      const preventDefault = vi.fn();
      const callback = vi.fn();
      selectHid!(
        { preventDefault },
        { deviceList: DEVICE_LIST, frame: frameOrigin === null ? null : { origin: frameOrigin } },
        callback,
      );
      expect(preventDefault).toHaveBeenCalledOnce();
      return callback.mock.calls[0]?.[0];
    };
    return {
      session,
      installed,
      setPermissionCheckHandler,
      devicePermission: devicePermission!,
      select,
    };
  }

  it("auto-grants and auto-selects only 6-DOF SpaceMouse devices for the app origin", () => {
    const { session, installed, setPermissionCheckHandler, devicePermission, select } = install();
    expect(installed).toBe(true);
    // Second call on the same session is a safe no-op
    expect(installSpaceMouseHidPermissions(session, APP_ORIGIN)).toBe(false);

    // No check handler means Electron's default stays in force: it allows the `hid` check and
    // denies `deprecated-sync-clipboard-read` (a silent `execCommand("paste")`). A blanket
    // `return true` handler here used to grant that clipboard read to every page in the session.
    expect(setPermissionCheckHandler).not.toHaveBeenCalled();

    expect(devicePermission({ deviceType: "hid", origin: APP_ORIGIN, device: SPACEMOUSE })).toBe(
      true,
    );
    // Some Electron paths serialize the origin as a URL spec with a trailing slash.
    expect(
      devicePermission({ deviceType: "hid", origin: `${APP_ORIGIN}/`, device: SPACEMOUSE }),
    ).toBe(true);
    expect(
      devicePermission({
        deviceType: "hid",
        origin: APP_ORIGIN,
        device: { vendorId: VENDOR_3DCONNEXION, productId: 0xc651, name: "CadMouse Wireless" },
      }),
    ).toBe(false);
    expect(devicePermission({ deviceType: "usb", origin: APP_ORIGIN, device: SPACEMOUSE })).toBe(
      false,
    );

    expect(select(APP_ORIGIN)).toBe("sm-pro");
  });

  it("denies third-party origins sharing the main session", () => {
    const { devicePermission, select } = install();
    for (const origin of [
      "https://evil.example",
      "http://127.0.0.1:3773",
      "http://localhost:5173",
      "file:///",
      "t3code://evil",
      "t3code-dev://app",
      "null",
      "",
    ]) {
      expect(devicePermission({ deviceType: "hid", origin, device: SPACEMOUSE })).toBe(false);
      expect(select(origin)).toBe("");
    }
    // A frame that navigated away or was destroyed before the chooser ran gets nothing.
    expect(select(null)).toBe("");
  });

  it("scopes the development build to its own scheme", () => {
    const { devicePermission, select } = install("t3code-dev://app");
    expect(
      devicePermission({ deviceType: "hid", origin: "t3code-dev://app", device: SPACEMOUSE }),
    ).toBe(true);
    expect(devicePermission({ deviceType: "hid", origin: APP_ORIGIN, device: SPACEMOUSE })).toBe(
      false,
    );
    expect(select("t3code-dev://app")).toBe("sm-pro");
  });

  it("grants nothing when no app origin is known", () => {
    const { devicePermission, select } = install("");
    expect(devicePermission({ deviceType: "hid", origin: "", device: SPACEMOUSE })).toBe(false);
    expect(select("")).toBe("");
  });
});
