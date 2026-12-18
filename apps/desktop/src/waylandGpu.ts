// oxlint-disable effecttsgo/node-builtin-import -- Linux bootstrap runs synchronously before Electron is ready.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const system = {
  hasSelector: () =>
    NodeFS.existsSync("/usr/share/vulkan/implicit_layer.d/VkLayer_MESA_device_select.json"),
  nodes: () => NodeFS.readdirSync("/sys/class/drm"),
  read: (node: string, name: string) =>
    NodeFS.readFileSync(NodePath.join("/sys/class/drm", node, "device", name), "utf8").trim(),
  display: (resources: string) =>
    NodeChildProcess.execFileSync(NodePath.join(resources, "wayland-render-node"), {
      encoding: "utf8",
      timeout: 500,
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim(),
};

// Chromium 152 can choose boot VGA for shared images before Dawn sees the Wayland
// display. Only handle the reproduced AMD boot + NVIDIA display configuration.
function displayHint(
  proc: NodeJS.Process,
  { hasSelector, nodes: list, read, display }: typeof system,
) {
  const env = proc.env;
  if (
    env.INK_GPU_ALIGN === "0" ||
    env.XDG_SESSION_TYPE !== "wayland" ||
    !env.WAYLAND_DISPLAY ||
    env.WAYLAND_SOCKET !== undefined ||
    [env.ELECTRON_OZONE_PLATFORM_HINT, env.OZONE_PLATFORM, env.EGL_PLATFORM].some(
      (value) => value !== undefined && value !== "wayland" && value !== "auto",
    )
  )
    return;
  if (env.__GLX_VENDOR_LIBRARY_NAME !== undefined && env.__GLX_VENDOR_LIBRARY_NAME !== "nvidia")
    return;
  // Cache sizes, logging and Omarchy's normal NVIDIA GLX setting do not select a Vulkan device.
  const selectors = [
    "DRI_PRIME",
    "NODEVICE_SELECT",
    "MESA_VK_DEVICE_SELECT",
    "MESA_VK_DEVICE_SELECT_FORCE_DEFAULT_DEVICE",
    "MESA_LOADER_DRIVER_OVERRIDE",
    "LIBGL_ALWAYS_SOFTWARE",
    "GALLIUM_DRIVER",
    "LIBGL_DRIVERS_PATH",
    "GBM_BACKEND",
    "__VK_LAYER_NV_optimus",
    "VK_ICD_FILENAMES",
    "VK_DRIVER_FILES",
    "VK_ADD_DRIVER_FILES",
    "VK_INSTANCE_LAYERS",
    "VK_LAYER_PATH",
    "VK_ADD_LAYER_PATH",
  ];
  if (selectors.some((key) => env[key] !== undefined)) return;
  if (
    Object.keys(env).some((key) =>
      /^(?:__NV_PRIME_RENDER_OFFLOAD|__EGL_VENDOR_LIBRARY_|VK_LOADER_(?:DRIVERS|LAYERS)_)/u.test(
        key,
      ),
    )
  )
    return;
  for (const arg of proc.argv.slice(1)) {
    if (arg === "--") break;
    if (/^--ozone-platform(?:-hint)?=(?:wayland|auto)$/u.test(arg)) continue;
    if (/^--(?:enable|disable)-features=/u.test(arg)) {
      if (/Vulkan|WebGPU|Gpu|SkiaRenderer|ANGLE|Dawn/iu.test(arg)) return;
      continue;
    }
    if (
      /^--(?:ozone-platform|gpu-|in-process-gpu|use-(?:gl|angle|vulkan|webgpu)|disable-gpu|enable-unsafe-webgpu|force[-_].*gpu|no-zygote|single-process)/u.test(
        arg,
      )
    )
      return;
  }

  if (!hasSelector()) return;
  const nodes = list().filter((name) => /^renderD\d+$/u.test(name));
  if (nodes.length !== 2) return;
  const target = nodes.find(
    (node) => read(node, "vendor") === "0x10de" && read(node, "boot_vga") === "0",
  );
  if (
    !target ||
    !nodes.some((node) => read(node, "vendor") === "0x1002" && read(node, "boot_vga") === "1")
  )
    return;
  const id = read(target, "device");
  if (!/^0x[0-9a-f]{4}$/u.test(id)) return;
  if (display(proc.resourcesPath) === "/dev/dri/" + target) return "10de:" + id.slice(2);
}

// The GPU zygote inherits the environment before JS runs. Replace this process
// once, then clear only our own hint before starting Ink, shells or other tools.
export function alignWaylandGpu(proc: NodeJS.Process, host = system) {
  if (
    proc.platform !== "linux" ||
    proc.arch !== "x64" ||
    !proc.versions.electron ||
    proc.defaultApp
  )
    return;
  const env = proc.env;
  if (env.INK_GPU_ALIGN_ONCE !== undefined) {
    if (
      env.MESA_VK_DEVICE_SELECT &&
      env.INK_GPU_ALIGN_ONCE === proc.pid + ":" + env.MESA_VK_DEVICE_SELECT
    ) {
      delete env.MESA_VK_DEVICE_SELECT;
      delete env.INK_GPU_ALIGN_ONCE;
    }
    return;
  }
  try {
    const hint = displayHint(proc, host);
    if (hint)
      proc.execve?.(proc.execPath, proc.argv, {
        ...env,
        MESA_VK_DEVICE_SELECT: hint,
        INK_GPU_ALIGN_ONCE: proc.pid + ":" + hint,
      });
  } catch {
    // Missing sysfs, EGL, Wayland, or a timed-out probe leaves startup unchanged.
  }
}
