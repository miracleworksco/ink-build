import { expect, it, vi } from "vite-plus/test";

import { alignWaylandGpu } from "./waylandGpu.ts";

const probe = vi.fn(() => "/dev/dri/renderD129");
const host = {
  hasSelector: () => true,
  nodes: () => ["renderD128", "renderD129"],
  read: (node: string, name: string): string => {
    const amd = node === "renderD128";
    if (name === "vendor") return amd ? "0x1002" : "0x10de";
    if (name === "boot_vga") return amd ? "1" : "0";
    if (name === "device") return "0x2206";
    throw new Error(name);
  },
  display: probe,
};

function start(extra: NodeJS.ProcessEnv = {}, args: string[] = [], system = host) {
  const env = {
    XDG_SESSION_TYPE: "wayland",
    WAYLAND_DISPLAY: "wayland-1",
    ELECTRON_OZONE_PLATFORM_HINT: "wayland",
    __GLX_VENDOR_LIBRARY_NAME: "nvidia",
    ...extra,
  };
  const execve = vi.fn();
  const proc = {
    platform: "linux",
    arch: "x64",
    versions: { electron: "44" },
    pid: 51,
    env,
    execve,
    execPath: "/app",
    argv: ["/app", "a b", ...args],
    resourcesPath: "/res",
  };
  alignWaylandGpu(proc as unknown as NodeJS.Process, system);
  return { env, execve };
}

it("aligns with the display once, then removes its own hint before starting services", () => {
  const { env, execve } = start();
  const hinted = { ...env, MESA_VK_DEVICE_SELECT: "10de:2206", INK_GPU_ALIGN_ONCE: "51:10de:2206" };
  expect(execve).toHaveBeenCalledExactlyOnceWith("/app", ["/app", "a b"], hinted);
  const next = start(hinted);
  expect(next.execve).not.toHaveBeenCalled();
  expect(next.env).toEqual(env);
});

it("keeps explicit device selections and the opt-out", () => {
  probe.mockClear();
  for (const choice of [
    { MESA_VK_DEVICE_SELECT: "1002:1234" },
    { DRI_PRIME: "1" },
    { INK_GPU_ALIGN: "0" },
  ]) {
    const { env, execve } = start(choice);
    expect(env).toMatchObject(choice);
    expect(execve).not.toHaveBeenCalled();
  }
  expect(probe).not.toHaveBeenCalled();
});

it("leaves startup alone when the display uses boot VGA or the probe fails", () => {
  probe.mockReturnValueOnce("/dev/dri/renderD128").mockImplementationOnce(() => {
    throw new Error("timeout");
  });
  expect(start().execve).not.toHaveBeenCalled();
  expect(start().execve).not.toHaveBeenCalled();
});

it("keeps ordinary Wayland and scaling flags while respecting renderer choices", () => {
  const args = [
    "--ozone-platform=wayland",
    "--ozone-platform-hint=auto",
    "--no-sandbox",
    "--force-device-scale-factor=1.5",
    "--enable-features=WaylandWindowDecorations",
    "--disable-features=Translate",
  ];
  expect(start({}, args).execve).toHaveBeenCalledOnce();
  probe.mockClear();
  for (const flag of [
    "--ozone-platform=x11",
    "--ozone-platform-hint=x11",
    "--use-angle=gl",
    "--use-vulkan=native",
    "--use-webgpu-adapter=foo",
    "--disable-gpu",
    "--disable-gpu-sandbox",
    "--gpu-launcher=test",
    "--in-process-gpu",
    "--single-process",
    "--enable-features=Translate,Vulkan",
    "--disable-features=UseSkiaRenderer",
    "--force-high-performance-gpu",
    "--force_high_performance_gpu",
    "--force_low_power_gpu",
  ]) {
    expect(start({}, [flag]).execve, flag).not.toHaveBeenCalled();
  }
  expect(probe).not.toHaveBeenCalled();
});

it("skips probing if the selector, display or two-card configuration is absent", () => {
  probe.mockClear();
  for (const env of [
    { WAYLAND_SOCKET: "9" },
    { WAYLAND_DISPLAY: "" },
    { XDG_SESSION_TYPE: "x11" },
    { __GLX_VENDOR_LIBRARY_NAME: "mesa" },
    { VK_DRIVER_FILES: "" },
    { INK_GPU_ALIGN_ONCE: "foreign" },
  ])
    expect(start(env).execve).not.toHaveBeenCalled();
  for (const overrides of [
    { hasSelector: () => false },
    { nodes: () => ["renderD128"] },
    { nodes: () => [...host.nodes(), "renderD130"] },
    { read: () => "0x8086" },
  ])
    expect(start({}, [], { ...host, ...overrides }).execve).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
});
