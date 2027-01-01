// oxlint-disable effecttsgo/node-builtin-import -- Local slicer executables and temporary artifacts.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeChildProcess from "node:child_process";
import * as NodeOS from "node:os";
import * as NodeCrypto from "node:crypto";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Schema from "effect/Schema";
import * as zip from "yauzl";
import { supportsLocalPrint } from "./localCapabilities.ts";
import { modelSlug } from "./exportFiles.ts";
import {
  isKlipper,
  isPrusa,
  klipperMachines,
  prusaMachines,
  refusal,
  type Printer,
} from "./printersStore.ts";
import {
  inkSourceIdentity,
  inkTreeDetached,
  isInkCliBinaryName,
  isRecord,
  parseJsonEnvelope,
  runInkCli,
  withoutSupplierSecrets,
  stopInkTree,
} from "./inkUtil.ts";
import { findOnPath, resolveExecutablePath, stripSurroundingQuotes } from "./toolbelt.ts";

/**
 * The first runnable executable among `explicit` paths, `names` on PATH, then `installed` paths.
 * Handles quoted PATH entries and a `Path`-cased variable. On Windows only an `.exe` counts: Node
 * refuses to spawn a `.cmd` or `.bat` without a shell (CVE-2024-27980), so an npm or Volta shim
 * earlier on PATH must not hide the real program.
 */
export function findExecutable(
  names: readonly string[],
  {
    explicit = [],
    installed = [],
    env = process.env,
    platform = HostProcess.Platform.defaultValue(),
  }: {
    readonly explicit?: readonly (string | undefined)[];
    readonly installed?: readonly string[];
    readonly env?: NodeJS.ProcessEnv;
    readonly platform?: NodeJS.Platform;
  } = {},
): string | null {
  const path = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const dirs = (env.PATH ?? (platform === "win32" ? env.Path : undefined) ?? "")
    .split(platform === "win32" ? ";" : ":")
    .map(stripSurroundingQuotes)
    .filter((dir) => dir && path.isAbsolute(dir));
  const spawnable = (found: string | null) =>
    found && (platform !== "win32" || found.toLowerCase().endsWith(".exe")) ? found : null;
  const resolve = (file: string | undefined) =>
    spawnable(resolveExecutablePath(file, platform)) ??
    (platform === "win32" && file && !/[.]exe$/i.test(file)
      ? spawnable(resolveExecutablePath(`${file}.exe`, platform))
      : null);
  for (const file of explicit) {
    const found = resolve(file);
    if (found) return found;
  }
  for (const name of names) {
    const found = spawnable(
      findOnPath(
        platform === "win32" && !/[.]exe$/i.test(name) ? `${name}.exe` : name,
        dirs,
        platform,
      ),
    );
    if (found) return found;
  }
  for (const file of installed) {
    const found = resolve(file);
    if (found) return found;
  }
  return null;
}

/** Where Bambu Studio and OrcaSlicer install themselves, outside PATH. */
function studioInstalls(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform === "win32") {
    const roots = [env.ProgramFiles, env.ProgramW6432, String.raw`C:\Program Files`];
    return [...new Set(roots.filter((root): root is string => Boolean(root)))].flatMap((root) => [
      NodePath.join(root, "Bambu Studio", "bambu-studio.exe"),
      NodePath.join(root, "OrcaSlicer", "orca-slicer.exe"),
    ]);
  }
  if (platform === "darwin") {
    const roots = [...(env.HOME ? [NodePath.join(env.HOME, "Applications")] : []), "/Applications"];
    return roots.flatMap((root) => [
      NodePath.join(root, "BambuStudio.app/Contents/MacOS/BambuStudio"),
      NodePath.join(root, "OrcaSlicer.app/Contents/MacOS/OrcaSlicer"),
    ]);
  }
  return [];
}

/** The running viewer knows its CLI even when the desktop install is off PATH. */
export function findInk(inkCli: string | null, env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  return findExecutable(["ink"], {
    explicit: [
      inkCli ?? undefined,
      env.INK_BIN,
      env.INK_ENGINE_BIN && isInkCliBinaryName(env.INK_ENGINE_BIN) ? env.INK_ENGINE_BIN : undefined,
    ],
    env,
    platform,
  });
}

// Report a broken override instead of silently picking another program on PATH.
function named(
  variable: "INK_SLICER_BIN" | "INK_STUDIO_BIN",
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
) {
  const value = env[variable]?.trim();
  if (!value) return { found: null, problem: null };
  const found = findExecutable([], { explicit: [value], env, platform });
  return {
    found,
    problem: found
      ? null
      : `${variable} is set to ${JSON.stringify(value)}, which is not a program this machine can run${platform === "win32" ? " (it must be an .exe)" : ""}. Fix it or unset it.`,
  };
}

export async function resolvePrint(
  inkCli: string | null,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
) {
  const { found, problem } = named("INK_SLICER_BIN", env, platform);
  const unavailable = (reason: string | null) => ({
    file: null,
    problem: reason,
    slice: [],
    fit: [],
  });
  if (problem) return unavailable(problem);
  // A standalone override takes the input directly. INK_BIN can be a renamed unified build.
  const candidate = async (file: string, unified: boolean) => {
    if (!(await supportsLocalPrint(file, unified, env, platform))) return null;
    return {
      file,
      problem: null,
      slice: unified ? ["print", "slice"] : [],
      fit: unified ? ["print", "fit"] : ["fit"],
    };
  };
  if (found)
    return (
      (await candidate(found, isInkCliBinaryName(found))) ??
      unavailable("Could not verify slicing and fit support in INK_SLICER_BIN. Fix it or unset it.")
    );
  const ink = findInk(inkCli, env, platform);
  const print = ink && (await candidate(ink, true));
  if (print) return print;
  const standalone = findExecutable(["ink-slicer"], { env, platform });
  return (
    (standalone ? await candidate(standalone, false) : null) ??
    unavailable(
      ink || standalone
        ? "Could not verify slicing and fit support. Update Ink or install Ink Slicer."
        : null,
    )
  );
}

function resolveStudio(env: NodeJS.ProcessEnv, platform: NodeJS.Platform) {
  const { found, problem } = named("INK_STUDIO_BIN", env, platform);
  const file = problem
    ? null
    : (found ??
      findExecutable(["bambu-studio", "orca-slicer"], {
        installed: studioInstalls(env, platform),
        env,
        platform,
      }));
  return { file, problem };
}

export async function detectSlicers(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = HostProcess.Platform.defaultValue(),
  inkCli: string | null = null,
) {
  const ink = await resolvePrint(inkCli, env, platform);
  const studio = resolveStudio(env, platform);
  return {
    ink: ink.file,
    studio: studio.file,
    /** Why a slicer named in the environment cannot be used. */
    problems: { ink: ink.problem, studio: studio.problem },
  };
}
/** A slice that did not finish, with Ink Slicer's reasons when it gave them. */
export class SliceFailed extends Schema.TaggedError<SliceFailed>()("SliceFailed", {
  message: Schema.String,
}) {}
const sliceFailed = (reasons: readonly string[] | undefined) =>
  new SliceFailed({
    message: reasons?.length ? reasons.join("; ") : "The slicer did not finish.",
  });

/**
 * The project file to slice, resolved through links. Refuses, in words a bot can act on, a path
 * that is missing, leaves the project, or is not a .ink or .stl file. Never names the real path.
 */
export function projectInput(root: string, file: string) {
  const real = NodeFS.realpathSync(root);
  const named = JSON.stringify(file.length > 200 ? `${file.slice(0, 200)}…` : file);
  const inside = (path: string) => path === real || path.startsWith(real + NodePath.sep);
  const outside = () => refusal(`${named} is outside the project. Give a path inside it.`);
  const asked = NodePath.resolve(real, file);
  const missing = () => refusal(`No file at ${named} in this project.`);
  let input: string;
  try {
    input = NodeFS.realpathSync(asked);
  } catch {
    throw inside(asked) ? missing() : outside();
  }
  // A link inside the project can lead out of it. Such a target reads as missing, so the answer
  // never tells whether a file exists outside the project.
  if (!inside(input)) throw inside(asked) ? missing() : outside();
  if (!NodeFS.statSync(input).isFile() || !/[.](ink|stl)$/i.test(input))
    throw refusal(`${named} is not a .ink or .stl file.`);
  return input;
}
/** What a slice is expected to take. Null where the slicer did not say. */
export interface SliceStats {
  readonly slicer: "ink-slicer" | "bambu-studio" | "orca-slicer";
  readonly minutes: number | null;
  readonly grams: number | null;
  readonly layers: number | null;
  /** Ink Slicer's independent G-code check against the part; null when not run. */
  readonly verified: boolean | null;
  /** Print risks the slicer found, in plain words. */
  readonly warnings: readonly string[];
}

const RISKS = [
  ["overhangs", "overhang", "overhangs"],
  ["floating_islands", "floating island", "floating islands"],
  ["thin_walls", "thin wall", "thin walls"],
  ["thermal_hotspots", "thermal hotspot", "thermal hotspots"],
] as const;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** Reads `ink print slice --json` output: layers, time, filament and risk counts. */
function inkSlicerStats(stdout: string) {
  const data = parseJsonEnvelope(stdout);
  if (!data) return null;
  const summary = isRecord(data.summary) ? data.summary : {};
  const risks = isRecord(data.risk_counts) ? data.risk_counts : {};
  const seconds = finite(summary.estimated_time_s);
  const grams = finite(summary.filament_mass_g);
  const layers = finite(summary.layer_count);
  const warnings: string[] = [];
  for (const [key, one, many] of RISKS) {
    const count = finite(risks[key]);
    if (count) warnings.push(`${count} ${count === 1 ? one : many}`);
  }
  if (data.passed === false)
    warnings.push(
      typeof data.error === "string" ? data.error.slice(0, 300) : "G-code verification failed",
    );
  return {
    sources: data.sources,
    minutes: seconds === null ? null : Math.max(1, Math.round(seconds / 60)),
    grams: grams === null ? null : Math.round(grams * 10) / 10,
    layers: layers === null ? null : Math.round(layers),
    verified: data.verification == null ? null : data.passed === true,
    warnings,
  };
}

/** `Metadata/slice_info.config` from a Bambu print package: seconds and grams for plate 1. */
function packageStats(config: string): { minutes: number | null; grams: number | null } {
  const value = (key: string) => {
    const match = new RegExp(`<metadata key="${key}" value="([0-9.]+)"`).exec(config);
    return match ? finite(Number(match[1])) : null;
  };
  const seconds = value("prediction");
  const grams = value("weight");
  return {
    minutes: seconds === null ? null : Math.max(1, Math.round(seconds / 60)),
    grams: grams === null ? null : Math.round(grams * 10) / 10,
  };
}

function inspectPackage(file: string, model: Printer["model"] | undefined) {
  return new Promise<{
    matches: boolean;
    preview?: string;
    minutes: number | null;
    grams: number | null;
  }>((resolve, reject) => {
    zip.open(file, { lazyEntries: true }, (err, archive) => {
      if (err || !archive) {
        reject(Error());
        return;
      }
      let plate = false,
        profile = false;
      let preview: string | undefined;
      let stats: { minutes: number | null; grams: number | null } = {
        minutes: null,
        grams: null,
      };
      archive.on("error", reject);
      archive.on("end", () =>
        resolve({ matches: plate && profile, ...(preview ? { preview } : {}), ...stats }),
      );
      archive.on("entry", (entry: zip.Entry) => {
        if (entry.fileName === "Metadata/plate_1.gcode" && entry.uncompressedSize > 0) plate = true;
        if (
          ![
            "Metadata/project_settings.config",
            "Metadata/plate_1.png",
            "Metadata/slice_info.config",
          ].includes(entry.fileName) ||
          entry.uncompressedSize > 1024 * 1024
        ) {
          archive.readEntry();
          return;
        }
        archive.openReadStream(entry, (error, stream) => {
          if (error || !stream) {
            archive.close();
            reject(Error());
            return;
          }
          const bytes: Buffer[] = [];
          stream
            .on("error", (streamError) => {
              archive.close();
              reject(streamError);
            })
            .on("data", (b: Buffer) => bytes.push(b))
            .on("end", () => {
              const content = Buffer.concat(bytes);
              if (entry.fileName.endsWith(".png"))
                preview = "data:image/png;base64," + content.toString("base64");
              else if (entry.fileName.endsWith("slice_info.config"))
                stats = packageStats(content.toString());
              else
                try {
                  const settings: unknown = JSON.parse(content.toString());
                  profile =
                    model !== undefined &&
                    isRecord(settings) &&
                    String(settings.printer_model)
                      .replace(/^Bambu Lab /i, "")
                      .replace("X1 Carbon", "X1C")
                      .toLowerCase() === model?.toLowerCase();
                } catch {
                  profile = false;
                }
              archive.readEntry();
            });
        });
      });
      archive.readEntry();
    });
  });
}
/** The printer a slice targets: a configured printer, or only its model for a dry run. */
export type SliceTarget = Pick<Printer, "model"> & { readonly id?: string | undefined };

/** The print bridge's check of a Voron file: its highest Z in mm and the leveling it runs. */
export type VetGcode = (
  model: string,
  file: string,
) => Promise<{ readonly maxZ: number; readonly leveling: string }>;

export async function slice(
  root: string,
  file: string,
  printer?: SliceTarget,
  material: unknown = "pla",
  signal?: AbortSignal,
  vet?: VetGcode,
  inkCli: string | null = null,
) {
  signal?.throwIfAborted();
  if (material !== "pla" && material !== "petg" && material !== "abs") throw Error();
  const input = projectInput(root, file);
  const direct = input.toLowerCase().endsWith(".ink");
  const print = direct ? await resolvePrint(inkCli) : null;
  signal?.throwIfAborted();
  const slicer = print ?? resolveStudio(process.env, HostProcess.Platform.defaultValue());
  const prusa = printer && isPrusa(printer.model) ? prusaMachines[printer.model] : undefined;
  const klipper = printer && isKlipper(printer.model) ? klipperMachines[printer.model] : undefined;
  if (klipper === null)
    throw refusal(
      "Ink Build doesn’t know this Klipper printer’s bed, so it won’t slice for it. It slices for Voron Trident 300 and Voron 2.4 350.",
    );
  // Printers that take plain G-code, sliced for their own machine.
  const gcode = prusa ?? klipper;
  if (gcode && !direct)
    throw refusal(
      `Ink Build prints only .ink parts on a ${printer?.model}. Slice an .stl for it in ${prusa ? "PrusaSlicer" : "OrcaSlicer"}.`,
    );
  const bin = slicer.file;
  if (!bin)
    throw refusal(
      slicer.problem ??
        (direct
          ? "Ink Slicer is not installed on this machine, so .ink files cannot be sliced here."
          : "Neither Bambu Studio nor OrcaSlicer is installed on this machine, so .stl files cannot be sliced here. Give the .ink file instead: Ink slices it itself."),
    );
  const identity = () =>
    inkSourceIdentity(input, { includeAssets: true, ...(direct && { inkCli: bin }) });
  const source = identity();
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ink-slice-"));
  const dispose = () => NodeFS.rmSync(dir, { recursive: true, force: true });
  try {
    const packaged = !direct || printer?.model === "X2D";
    const id = NodeCrypto.randomUUID();
    // A Prusa or Klipper printer shows the file's own name, so name the part there. The print
    // bridge takes only a name that starts with a letter or digit and has no "..".
    const part =
      modelSlug(input, null)
        .replace(/[.]{2,}/g, ".")
        .replace(/^[^a-zA-Z0-9]+/, "") || "model";
    const filename = gcode
      ? `${part.slice(0, 40).replace(/[.]+$/, "")}-${id.slice(0, 8)}.gcode`
      : "ink-" + id + (packaged ? ".gcode.3mf" : ".gcode");
    const output = NodePath.join(dir, filename);
    const machine =
      gcode ?? (printer?.model === "X2D" ? "x2d" : printer?.model === "A1" ? "a1" : "bambu");
    const profiles = process.env.INK_STUDIO_SETTINGS;
    const args = print
      ? [
          ...print.slice,
          input,
          "--machine",
          machine,
          "--material",
          material,
          "--verify",
          "--json",
          // As the print service sends it: straight moves only.
          ...(gcode ? ["--no-arcs"] : []),
          packaged ? "--gcode-3mf" : "--gcode",
          output,
        ]
      : [
          "--slice",
          "0",
          "--export-3mf",
          output,
          ...(profiles ? ["--load-settings", profiles] : []),
          input,
        ];
    const stdout = await new Promise<string>((resolve, reject) => {
      // Installed slicers are often wrapper scripts. Stop the whole tree on cancel or timeout,
      // since the real slicer holds our pipes open.
      const child = NodeChildProcess.spawn(bin, args, {
        cwd: dir,
        env: withoutSupplierSecrets(),
        stdio: ["ignore", direct ? "pipe" : "ignore", "pipe"],
        detached: inkTreeDetached(),
        windowsHide: true,
      });
      const kill = () => stopInkTree(child);
      // oxlint-disable-next-line effecttsgo/global-timers -- Cleared when the slicer closes.
      const timer = setTimeout(kill, 180000);
      const chunks: Buffer[] = [];
      // The slicer's own last words, kept short: why a slice failed.
      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-4096);
      });
      let size = 0;
      child.stdout?.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size <= 8 * 1024 * 1024) chunks.push(chunk);
      });
      // Wait for close before cleaning up the directory the child writes into.
      signal?.addEventListener("abort", kill, { once: true });
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", kill);
      };
      child.once("error", (error) => {
        settle();
        reject(error);
      });
      child.once("close", (code) => {
        settle();
        if (signal?.aborted) return reject(signal.reason);
        const text = Buffer.concat(chunks).toString();
        if (code === 0) resolve(text);
        else {
          const said = stderr
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => /error|fail/i.test(line))
            .slice(-2)
            .map((line) => line.slice(0, 300));
          reject(sliceFailed([...said, ...((direct && inkSlicerStats(text)?.warnings) || [])]));
        }
      });
    });
    const size = NodeFS.statSync(output).size;
    if (!size || size > 512 * 1024 * 1024) throw Error();
    // Ink Slicer's own verdict is not enough for a Voron: an older one (INK_SLICER_BIN, PATH) may
    // have written this. The print bridge reads the G-code as Klipper does, and again before it
    // starts the file.
    let vetted;
    if (klipper && printer) {
      if (!vet) throw refusal("Ink Build can’t check this print, so it won’t send it.");
      try {
        vetted = await vet(printer.model, output);
      } catch (error) {
        throw refusal(
          `Ink Build won’t send this print: ${error instanceof Error ? error.message : "it could not be checked"}`,
        );
      }
    }
    const info = packaged
      ? await inspectPackage(output, printer?.model)
      : { matches: false, minutes: null, grams: null };
    const reported = direct ? inkSlicerStats(stdout) : null;
    // `orca-slicer.exe` on Windows, `OrcaSlicer` inside the macOS app.
    const orca = /orca/i.test(NodePath.basename(bin));
    const stats: SliceStats = {
      slicer: direct ? "ink-slicer" : orca ? "orca-slicer" : "bambu-studio",
      minutes: reported?.minutes ?? info.minutes,
      grams: reported?.grams ?? info.grams,
      layers: reported?.layers ?? null,
      verified: reported?.verified ?? null,
      warnings: reported?.warnings ?? [],
    };
    const hash = NodeCrypto.createHash("md5");
    for await (const chunk of NodeFS.createReadStream(output)) hash.update(chunk);
    signal?.throwIfAborted();
    // The Printers panel takes a project path, with no viewer revision. Ask the
    // same slicer to load it again without slicing, including its imports.
    const changed = () => refusal("The model changed. Check the file and slice again.");
    if (direct && !reported) throw sliceFailed(["Ink Slicer did not return a report."]);
    if (print && reported?.sources !== undefined) {
      const fit = await runInkCli(bin, [...print.fit, input, "--machine", machine], {
        cwd: dir,
        timeoutMs: 180000,
        ...(signal && { signal }),
      });
      signal?.throwIfAborted();
      if (
        fit.code !== 0 ||
        typeof reported.sources !== "string" ||
        !reported.sources ||
        parseJsonEnvelope(fit.stdout)?.sources !== reported.sources
      )
        throw changed();
    }
    if (!source || projectInput(root, file) !== input || identity() !== source) throw changed();
    return {
      id,
      printer: printer?.id,
      filename,
      output,
      dispose,
      md5: hash.digest("hex").toUpperCase(),
      name: NodePath.basename(input),
      // A package names its printer. Plain G-code was sliced for this one's own machine, and counts
      // only when Ink Slicer checked it.
      matches: Boolean(printer?.id) && (gcode ? stats.verified === true : info.matches),
      ...(info.preview ? { preview: info.preview } : {}),
      ...(vetted ? { levels: vetted.leveling } : {}),
      stats,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
